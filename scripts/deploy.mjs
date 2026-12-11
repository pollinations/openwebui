import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    containerApp,
    ENVIRONMENT,
    IMAGE,
    STORAGE_ACCOUNT,
    TARGETS,
} from "../config.js";

// Usage (through sops, so the secrets never touch disk unencrypted for long):
//   npm run deploy            # production
//   npm run deploy:staging
const [secretPath, target = "production"] = process.argv.slice(2);
const t = TARGETS[target];
if (!secretPath || !t) {
    console.error(
        "Usage: node scripts/deploy.mjs <json-path> [production|staging]",
    );
    process.exit(1);
}
const secrets = JSON.parse(await readFile(secretPath, "utf8"))[target];
for (const name of ["WEBUI_SECRET_KEY", "DATABASE_URL"]) {
    if (!secrets?.[name]) throw new Error(`Missing ${name} for ${target}`);
}

const az = (...args) =>
    execFileSync("az", [...args, "--only-show-errors"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
    }).trim();
const base = ["-g", t.resourceGroup, "-n", t.app];
const exists =
    az(
        "containerapp",
        "list",
        "-g",
        t.resourceGroup,
        "--query",
        `[?name=='${t.app}'].name`,
        "-o",
        "tsv",
    ) === t.app;

// `create --yaml` fails with a 400 in Azure CLI 2.93 (containerapp 1.3.0b6),
// so a new app starts bare and takes its definition through `update --yaml`.
if (!exists) {
    az(
        "containerapp",
        "create",
        ...base,
        "--environment",
        ENVIRONMENT,
        "--workload-profile-name",
        "Consumption",
        "--image",
        IMAGE,
        "-o",
        "none",
    );
}
const dir = await mkdtemp(join(tmpdir(), "openwebui-"));
try {
    const file = join(dir, "app.yaml");
    await writeFile(file, JSON.stringify(containerApp(t, secrets)), {
        mode: 0o600,
    });
    az("containerapp", "update", ...base, "--yaml", file, "-o", "none");
} finally {
    await rm(dir, { recursive: true, force: true });
}

// A secret-only change does not start a new revision; see README "Restarting".

// The app's own identity writes uploads to its Blob container.
const principal = az(
    "containerapp",
    "show",
    ...base,
    "--query",
    "identity.principalId",
    "-o",
    "tsv",
);
const account = az(
    "storage",
    "account",
    "show",
    "-n",
    STORAGE_ACCOUNT,
    "--query",
    "id",
    "-o",
    "tsv",
);
az(
    "role",
    "assignment",
    "create",
    "--assignee-object-id",
    principal,
    "--assignee-principal-type",
    "ServicePrincipal",
    "--role",
    "Storage Blob Data Contributor",
    "--scope",
    `${account}/blobServices/default/containers/${t.container}`,
    "-o",
    "none",
);

console.log(
    `Deployed ${t.app}: https://${az("containerapp", "show", ...base, "--query", "properties.configuration.ingress.fqdn", "-o", "tsv")}`,
);
