import { createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import type { FetchLike } from "../lib/auth-client.js";
import { normalizeApiUrl } from "../lib/auth-store.js";
import { type CloudContract, cloudContract } from "./contract.js";

export type CloudClient = ContractRouterClient<CloudContract>;

export interface CreateCloudClientOptions {
	apiUrl: string;
	token: string;
	fetchImpl?: FetchLike;
	timeoutMs?: number;
}

export function createCloudClient({
	apiUrl,
	token,
	fetchImpl = fetch,
	timeoutMs = 30_000,
}: CreateCloudClientOptions): CloudClient {
	const base = normalizeApiUrl(apiUrl);
	const link = new OpenAPILink(cloudContract, {
		url: `${base}/api/v1`,
		headers: () => ({
			Authorization: `Bearer ${token}`,
		}),
		fetch: (request, init) => {
			const timeoutSignal = AbortSignal.timeout(timeoutMs);
			const signal = request.signal
				? AbortSignal.any([request.signal, timeoutSignal])
				: timeoutSignal;
			return fetchImpl(request, { ...init, signal });
		},
	});
	return createORPCClient(link);
}
