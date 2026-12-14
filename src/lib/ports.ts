import type { Ports } from "../core/ports.js";

// The clock is independent of the caller's working directory.
export function realPorts(_cwd?: string): Ports {
	return { now: () => new Date() };
}
