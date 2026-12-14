import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { verifyCors, verifyHealth, verifyRedirect } from "./verify.mjs";

test("health verification requires a successful, healthy JSON response", async () => {
    let status = 200;
    let body = JSON.stringify({ status: true });
    const server = createServer((_request, response) => {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(body);
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${server.address().port}/health`;
    try {
        await verifyHealth(url);
        body = JSON.stringify({ status: false });
        await assert.rejects(verifyHealth(url), /unhealthy/);
        body = JSON.stringify({ status: true });
        status = 503;
        await assert.rejects(verifyHealth(url), /HTTP 503/);
        status = 200;
        body = "<html>Sign in</html>";
        await assert.rejects(verifyHealth(url), SyntaxError);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test("legacy redirect must be permanent and preserve the chat URL", async () => {
    const path = "/c/example?source=legacy";
    const canonical = "https://openwebui.pollinations.app";
    let location = canonical + path;
    let status = 308;
    const server = createServer((_request, response) => {
        response.writeHead(status, { Location: location });
        response.end();
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const source = `http://127.0.0.1:${server.address().port}${path}`;
    try {
        await verifyRedirect(source, canonical + path);
        location = canonical + "/c/example";
        await assert.rejects(verifyRedirect(source, canonical + path));
        status = 302;
        await assert.rejects(
            verifyRedirect(source, canonical + path),
            /permanent redirect/,
        );
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test("CORS verification requires the foreign origin to be refused", async () => {
    let status;
    let echoOrigin;
    const server = createServer((request, response) => {
        if (echoOrigin) {
            response.setHeader(
                "Access-Control-Allow-Origin",
                request.headers.origin,
            );
        }
        response.writeHead(status);
        response.end();
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${server.address().port}/api/v1/auths/`;
    const origin = "https://other.example";
    try {
        [status, echoOrigin] = [400, false];
        await verifyCors(url, origin);
        [status, echoOrigin] = [200, true];
        await assert.rejects(verifyCors(url, origin), /HTTP 200/);
        [status, echoOrigin] = [400, true];
        await assert.rejects(verifyCors(url, origin), /CORS allows/);
        [status, echoOrigin] = [502, false];
        await assert.rejects(verifyCors(url, origin), /HTTP 502/);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
