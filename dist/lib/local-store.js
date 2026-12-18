import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { and, desc, eq, getTableColumns, isNotNull, like, sql, } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import * as git from "./clis/git.js";
import { stageFiles } from "./local-db/files.js";
import { imageFile, notRunSchema, readCheck, readRun, readScreenRun, readStory, writeCheck, writeStory, } from "./local-db/mapping.js";
import { openDatabase } from "./local-db/open.js";
import { artifact, checkResult, checkRun, commandRun, screenRun, screenStory, } from "./local-db/schema.js";
export class LocalStore {
    root;
    attachments;
    database;
    branch;
    constructor({ gitDir, commonDir, branch }) {
        this.root = join(commonDir ?? gitDir, "lapdog");
        this.attachments = join(this.root, "attachments");
        this.branch = branch === "HEAD" ? undefined : branch;
    }
    get db() {
        this.database ??= openDatabase(this.root);
        return this.database;
    }
    async close() {
        (await this.database)?.$client.close();
        this.database = undefined;
    }
    logPath(pathname) {
        if (pathname
            .split(/[\\/]/)
            .some((part) => !part || part === ".." || part === "."))
            throw new Error("invalid artifact path");
        return relative(process.cwd(), join(this.attachments, pathname));
    }
    async readLogFile(path) {
        if (!path)
            return undefined;
        try {
            return await readFile(path, "utf8");
        }
        catch (error) {
            if (error.code === "ENOENT")
                return undefined;
            throw error;
        }
    }
    async readRunByPrefix(prefix) {
        const rows = /^[a-f0-9]+$/.test(prefix)
            ? await (await this.db)
                .select()
                .from(commandRun)
                .where(like(commandRun.id, `${prefix}%`))
                .limit(2)
            : [];
        if (rows.length === 0)
            throw new Error(`no record matching ${prefix}`);
        if (rows.length > 1)
            throw new Error(`ambiguous record prefix ${prefix}`);
        return readRun(rows[0]);
    }
    async latestRun(commit, name) {
        const [row] = await (await this.db)
            .select()
            .from(commandRun)
            .where(and(eq(commandRun.sha, commit), eq(commandRun.name, name)))
            .orderBy(desc(commandRun.startedAt), sql `${commandRun}.rowid desc`)
            .limit(1);
        return row && readRun(row);
    }
    async listRuns(commit) {
        const db = await this.db;
        const ranked = db
            .select({
            ...getTableColumns(commandRun),
            rank: sql `row_number() over (partition by ${commandRun.name} order by ${commandRun.startedAt} desc, ${commandRun}.rowid desc)`.as("rank"),
        })
            .from(commandRun)
            .where(eq(commandRun.sha, commit))
            .as("ranked");
        const rows = await db
            .select()
            .from(ranked)
            .leftJoin(artifact, eq(ranked.logArtifactId, artifact.id))
            .where(eq(ranked.rank, 1))
            .orderBy(ranked.name);
        return rows.map(({ ranked: run, artifact: log }) => {
            const { id, record } = readRun(run);
            const file = log && this.logPath(log.pathname);
            return {
                id,
                record,
                name: record.name,
                hasLog: !!file && existsSync(file),
            };
        });
    }
    async runLogPath(commit, id) {
        const [row] = await (await this.db)
            .select({ path: artifact.pathname })
            .from(commandRun)
            .innerJoin(artifact, eq(commandRun.logArtifactId, artifact.id))
            .where(and(eq(commandRun.sha, commit), eq(commandRun.id, id)));
        return row?.path ? this.logPath(row.path) : undefined;
    }
    async writeRun({ record, files, branch }) {
        const db = await this.db;
        const id = randomBytes(5).toString("hex");
        const rows = await stageFiles(this.attachments, "run", id, files);
        const insert = db.insert(commandRun).values({
            id,
            sha: record.commit,
            branch: branch ?? this.branch,
            name: record.name,
            ...record.command,
            outcome: record.outcome,
            exitCode: record.exitCode,
            durationMs: record.durationMs,
            startedAt: new Date(record.startedAt),
            logArtifactId: rows.get("output.log")?.id,
        });
        // libSQL executes each batch in one transaction on the configured connection.
        if (rows.size > 0)
            await db.batch([db.insert(artifact).values([...rows.values()]), insert]);
        else
            await insert;
        const log = rows.get("output.log");
        return { id, localPath: log && this.logPath(log.pathname) };
    }
    async listChecks(commit) {
        const db = await this.db;
        const ranked = db
            .select({
            ...getTableColumns(checkResult),
            createdAt: checkRun.createdAt,
            rank: sql `row_number() over (partition by ${checkResult.name} order by ${checkRun.createdAt} desc, ${checkRun}.rowid desc)`.as("rank"),
        })
            .from(checkRun)
            .innerJoin(checkResult, eq(checkResult.runId, checkRun.id))
            .where(eq(checkRun.sha, commit))
            .as("ranked");
        const workflow = sql `json_extract(${checkRun.notRun}, '$.workflowFile')`;
        const skipped = db
            .select({
            notRun: checkRun.notRun,
            workflow: workflow.as("workflow"),
            rank: sql `row_number() over (partition by ${workflow} order by ${checkRun.createdAt} desc, ${checkRun}.rowid desc)`.as("rank"),
        })
            .from(checkRun)
            .where(and(eq(checkRun.sha, commit), isNotNull(checkRun.notRun)))
            .as("skipped");
        const checks = await db
            .select()
            .from(ranked)
            .where(eq(ranked.rank, 1))
            .orderBy(ranked.name);
        const workflows = await db
            .select()
            .from(skipped)
            .where(eq(skipped.rank, 1))
            .orderBy(sql `workflow`);
        return {
            checks: checks.map(readCheck),
            notRun: workflows.flatMap((row) => notRunSchema.parse(row.notRun).entries),
        };
    }
    async checkLogPath(commit, name) {
        const [row] = await (await this.db)
            .select({ path: artifact.pathname })
            .from(checkRun)
            .innerJoin(checkResult, eq(checkResult.runId, checkRun.id))
            .leftJoin(artifact, eq(checkResult.logArtifactId, artifact.id))
            .where(and(eq(checkRun.sha, commit), eq(checkResult.name, name)))
            .orderBy(desc(checkRun.createdAt), sql `${checkRun}.rowid desc`)
            .limit(1);
        return row?.path ? this.logPath(row.path) : undefined;
    }
    async readLog(target) {
        const path = target.kind === "check"
            ? await this.checkLogPath(target.commit, target.name)
            : await this.runLogPath(target.commit, target.id);
        const content = await this.readLogFile(path);
        return content === undefined ? undefined : { content, localPath: path };
    }
    async writeChecks(input) {
        const db = await this.db;
        const id = randomUUID();
        const rows = await stageFiles(this.attachments, "checks", id, input.logs.map(({ name, log }) => ({
            name: `${name}.log`,
            bytes: Buffer.from(log ?? ""),
            mediaType: "text/plain",
        })));
        const localPaths = new Map();
        const results = input.checks.map((check) => writeCheck(id, check, (name) => {
            const row = rows.get(`${name}.log`);
            if (row)
                localPaths.set(name, this.logPath(row.pathname));
            return row?.id;
        }));
        await db.batch([
            db.insert(checkRun).values({
                id,
                sha: input.sha,
                branch: input.branch ?? this.branch,
                notRun: input.notRun,
            }),
            ...[...rows.values()].map((row) => db.insert(artifact).values(row)),
            ...results.map((row) => db.insert(checkResult).values(row)),
        ]);
        return { id, localPaths };
    }
    async readScreens(commit) {
        const db = await this.db;
        const latest = db
            .select()
            .from(screenRun)
            .where(eq(screenRun.headSha, commit))
            .orderBy(desc(screenRun.createdAt), sql `${screenRun}.rowid desc`)
            .limit(1)
            .as("latest");
        const before = alias(artifact, "before"), after = alias(artifact, "after"), diff = alias(artifact, "diff");
        const rows = await db
            .select()
            .from(latest)
            .leftJoin(screenStory, eq(screenStory.screenRunId, latest.id))
            .leftJoin(before, eq(before.id, screenStory.beforeArtifactId))
            .leftJoin(after, eq(after.id, screenStory.afterArtifactId))
            .leftJoin(diff, eq(diff.id, screenStory.diffArtifactId))
            .orderBy(sql `${screenStory}.rowid`);
        if (!rows[0])
            return undefined;
        const run = readScreenRun(rows[0].latest);
        return {
            baseSha: run.baseSha,
            headSha: run.headSha,
            note: run.note ?? undefined,
            storybookConfig: run.storybookConfig ?? undefined,
            outDir: join(this.attachments, "screens", run.id),
            results: rows.flatMap((row) => row.screen_story
                ? [readStory(row.screen_story, [row.before, row.after, row.diff])]
                : []),
        };
    }
    async writeScreens(input) {
        const db = await this.db;
        const id = randomUUID();
        const files = input.results.flatMap((story) => story.images.map(({ file, githubUrl }) => ({
            githubUrl,
            name: imageFile.parse(file),
            source: join(input.outDir, file),
            mediaType: "image/png",
        })));
        const rows = await stageFiles(this.attachments, "screens", id, files);
        const stories = input.results.map((story) => writeStory(id, story, (file) => rows.get(file)?.id));
        const { baseSha, headSha, note, storybookConfig, branch } = input;
        await db.batch([
            db.insert(screenRun).values({
                id,
                baseSha,
                headSha,
                note,
                storybookConfig,
                branch: branch ?? this.branch,
            }),
            ...[...rows.values()].map((row) => db.insert(artifact).values(row)),
            ...stories.map((row) => db.insert(screenStory).values(row)),
        ]);
        return { id };
    }
    async readCommit(commit) {
        const [{ checks, notRun }, runs, screens] = await Promise.all([
            this.listChecks(commit),
            this.listRuns(commit),
            this.readScreens(commit),
        ]);
        return { checks, notRun, runs, screens };
    }
}
export async function createLocalStore(cwd = process.cwd()) {
    const root = await git.repositoryRoot(cwd);
    const common = await git.commonDir(root);
    return new LocalStore({
        gitDir: resolve(root, common),
        branch: await git.currentBranch(root),
    });
}
