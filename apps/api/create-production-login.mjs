// Run once by the project's owner: `node apps/api/create-production-login.mjs`.
// Makes the production database's login, allows it into that one database only, and saves the connection in
// apps/api/.env.production (readable by you alone, never committed). The password is never shown.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const PROJECT = "theoysterstudios-crm", NUMBER = "654703145708", DB = "oyster-crm", USER = "crm-app";
const file = new URL("./.env.production", import.meta.url);
if (existsSync(file)) { console.log("apps/api/.env.production already exists, so nothing was changed."); process.exit(1); }
const from = readFileSync(new URL("./.env", import.meta.url), "utf8").match(/^MONGODB_URI=(.*)$/m)?.[1];
if (!from) { console.log("No MONGODB_URI in apps/api/.env, so nothing was changed."); process.exit(1); }

const token = execFileSync("gcloud", ["auth", "print-access-token"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
// curl -4: this Mac's IPv6 doesn't answer, and Google's own tools wait on it.
function google(method, url, body) {
  const args = ["-4", "-s", "-m", "60", "-K", "-", "-X", method, "-H", "Content-Type: application/json", "-H", `x-goog-user-project: ${PROJECT}`];
  if (body) args.push("-d", JSON.stringify(body));
  const out = JSON.parse(execFileSync("curl", [...args, url], { encoding: "utf8", input: `header = "Authorization: Bearer ${token}"\n` }) || "{}");
  if (out.error) throw new Error(out.error.message);
  return out;
}

const base = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/${DB}`;
const { uid, locationId } = google("GET", base);
const { securePassword } = google("POST", `${base}/userCreds?userCredsId=${USER}`, {});
if (!securePassword) throw new Error("Google returned no password");
const to = `mongodb://${USER}:${encodeURIComponent(securePassword)}@${uid}.${locationId}.firestore.goog:443/${DB}?loadBalanced=true&tls=true&authMechanism=SCRAM-SHA-256&retryWrites=false`;
writeFileSync(file, `# Production database copy. Private: never commit or share.\nFROM_MONGODB_URI=${from}\nTO_MONGODB_URI=${to}\n`, { mode: 0o600, flag: "wx" });

const iam = `https://cloudresourcemanager.googleapis.com/v1/projects/${PROJECT}`;
const policy = google("POST", `${iam}:getIamPolicy`, { options: { requestedPolicyVersion: 3 } });
policy.version = 3;
policy.bindings.push({
  role: "roles/datastore.owner",
  members: [`principal://firestore.googleapis.com/projects/${NUMBER}/name/databases/${DB}/userCreds/${USER}`],
  condition: { title: "crm-database-only", expression: `resource.name == "projects/${PROJECT}/databases/${DB}"` },
});
google("POST", `${iam}:setIamPolicy`, { policy });
console.log("Done. The production database login is saved in apps/api/.env.production.");
