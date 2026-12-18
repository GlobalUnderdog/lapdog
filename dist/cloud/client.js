import { createORPCClient } from "@orpc/client";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import { normalizeApiUrl } from "../lib/auth-store.js";
import { cloudContract } from "./contract.js";
export function createCloudClient({ apiUrl, token, requireApp, fetchImpl = fetch, timeoutMs = 30_000, }) {
    const base = normalizeApiUrl(apiUrl);
    const link = new OpenAPILink(cloudContract, {
        url: `${base}/api/v1`,
        headers: () => token
            ? {
                Authorization: `Bearer ${token}`,
                ...(requireApp ? { "x-lapdog-require-app": "1" } : {}),
            }
            : {},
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
