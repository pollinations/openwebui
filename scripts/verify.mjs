import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

export async function verifyHealth(url) {
    const response = await fetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
    });
    assert.equal(response.status, 200, `${url}: HTTP ${response.status}`);
    assert.equal((await response.json()).status, true, `${url}: unhealthy`);
}

export async function verifyRedirect(url, expectedLocation) {
    const response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
    });
    assert.equal(response.status, 308, `${url}: expected a permanent redirect`);
    assert.equal(response.headers.get("location"), expectedLocation);
}

// Open WebUI's CORS middleware refuses a preflight from an origin it does not
// allow with a 400 and no Access-Control-Allow-Origin header.
export async function verifyCors(url, foreignOrigin) {
    const response = await fetch(url, {
        method: "OPTIONS",
        headers: {
            Origin: foreignOrigin,
            "Access-Control-Request-Method": "GET",
        },
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
    });
    assert.equal(response.status, 400, `${url}: HTTP ${response.status}`);
    assert.equal(
        response.headers.get("access-control-allow-origin"),
        null,
        `${url}: CORS allows ${foreignOrigin}`,
    );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    const canonical = "https://openwebui.pollinations.app";
    for (const path of ["/health", "/health/db"]) {
        const url = `${canonical}${path}`;
        for (let attempt = 1; ; attempt++) {
            try {
                await verifyHealth(url);
                console.log(`Healthy: ${url}`);
                break;
            } catch (error) {
                if (attempt === 12) throw error;
                await new Promise((resolve) => setTimeout(resolve, 5_000));
            }
        }
    }
    await verifyCors(
        `${canonical}/api/v1/auths/`,
        "https://cors-check.pollinations.app",
    );
    console.log("CORS refuses a foreign origin");
    // Cloudflare redirect rules send the old hostnames to the canonical one.
    const path = "/c/cutover-verification?source=legacy";
    for (const legacy of [
        "https://openwebui.pollinations.ai",
        "https://openwebui.myceli.ai",
    ]) {
        await verifyRedirect(`${legacy}${path}`, `${canonical}${path}`);
        console.log(`Redirects with its path and query: ${legacy}`);
    }
}
