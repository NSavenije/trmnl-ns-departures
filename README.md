# TRMNL - NS departure times

Pushes live Dutch Railways (NS) departure times for a set of stations to a
TRMNL e-ink display, using a Kubernetes CronJob on your own k3s cluster that
POSTs to a TRMNL "Private Plugin" webhook.

Configured by default for: Utrecht Zuilen, Amsterdam Zuid, Amsterdam Bijlmer
ArenA, Utrecht Centraal.

## How it works

1. A CronJob runs every 10 minutes on your k3s cluster.
2. It calls NS's Reisinformatie API: first `/stations` to resolve your
   configured station names to NS station codes, then `/departures` for each
   station.
3. It POSTs a compact JSON summary to TRMNL's webhook endpoint for your
   Private Plugin, which stores it as `merge_variables` available to the
   Liquid templates.
4. TRMNL's own scheduled refresh renders the Liquid templates onto the
   device the next time it checks in.

No inbound exposure is needed from your cluster - it only makes outbound
HTTPS calls to `apiportal.ns.nl` and `trmnl.com`.

## 1. Create the TRMNL Private Plugin

**Already done** - the plugin "NS Vertrektijden" (plugin_settings id `574829`)
is created on your TRMNL account with strategy Webhook, and the four
templates below are already pasted into its Full / Half H / Half V /
Quadrant slots and verified against live data in the Markup Editor's preview.
Its webhook URL (treat like a secret - don't commit it to a public repo):

```
https://trmnl.com/api/custom_plugins/c8729b1b-88ba-4672-8aae-b069e3181674
```

If you ever recreate the plugin from scratch:

1. In the TRMNL dashboard, create a new **Private Plugin**.
2. Set its strategy to **Webhook**, then save - this generates a
   **Plugin Settings UUID**, shown next to "Webhook URL" on the plugin's
   settings page.
3. Your webhook URL is:
   `https://trmnl.com/api/custom_plugins/<PLUGIN_SETTINGS_UUID>`
4. Open the Markup Editor and paste the four templates from
   [`trmnl-templates/`](trmnl-templates/) into the matching layout slots:
   `full.liquid` -> Full, `half_horizontal.liquid` -> Half horizontal,
   `half_vertical.liquid` -> Half vertical, `quadrant.liquid` -> Quadrant.
   (The code editor is CodeMirror - pasting via some automation only fills
   the DOM node without registering the change; typing, or a real paste
   keystroke, is what the editor's state actually picks up.)
5. TRMNL's free tier allows **12 webhook POSTs/hour** and a **5 KB** payload
   (30/hour and 10 KB on TRMNL+). The CronJob here defaults to every 10
   minutes to stay comfortably under that - see the comment in
   [`k8s/cronjob.yaml`](k8s/cronjob.yaml) if you want to tighten it.

> The exact Liquid variable names needed (`stations`, `station.name`,
> `station.departures`, `dep.time` etc.) match what the aggregator script
> posts. If TRMNL's Markup Editor "Your Variables" panel shows them nested
> differently (e.g. under `merge_variables.stations` instead of `stations`),
> adjust the `{{ }}` paths in the templates accordingly - the panel is the
> source of truth for your account.

## 2. Get your NS API key

You said you already have one from https://apiportal.ns.nl - make sure it's
subscribed to the **Reisinformatie API (Reisinformatie - treinreiziger)**
product, which is what exposes `/departures` and `/stations`.

This follows the same pattern as your `aoc/aoc-slack-fastapi` project: source
lives on GitHub, Forgejo pull-mirrors it (container registry + what Argo CD
reads), and a GitHub Actions workflow builds/pushes the image. None of the
steps below are done yet - they write to your live Forgejo/cluster, which I
left to you rather than doing with an extracted admin token.

### 3. One-time infra setup (manual)

1. **Create a GitHub repo** and push this folder's contents to it as `main`:
   ```powershell
   cd trmnl-ns-departures
   git init -b main
   git add .
   git commit -m "Initial TRMNL NS departures plugin"
   gh repo create NSavenije/trmnl-ns-departures --private --source=. --remote=origin --push
   ```
2. **Create a `homelab` org on Forgejo** (`git.noudsavenije.nl/-/admin` or the
   "+" menu) for misc personal/device projects, and in it a pull-mirror repo
   named `trmnl-ns-departures` of `https://github.com/NSavenije/trmnl-ns-departures`
   (New Migration -> GitHub -> tick "This repository will be a mirror").
3. **Create a Forgejo package token** (your user -> Settings -> Applications)
   scoped `write:package, read:package`, and add it to the GitHub repo as two
   Actions secrets (Settings -> Secrets and variables -> Actions):
   - `FORGEJO_PACKAGE_USERNAME` - your Forgejo username
   - `FORGEJO_PACKAGE_TOKEN` - the token above
4. **Push to `main`** (or run the `deploy` workflow manually) to build and
   push the first image to `git.noudsavenije.nl/homelab/trmnl-ns-departures`.
5. **Create the namespace secrets** (see
   [`k8s/SECRETS.md`](k8s/SECRETS.md)) - `trmnl-secrets` (NS_API_KEY,
   TRMNL_WEBHOOK_URL) and the `forgejo-registry` image-pull secret, both via
   `kubectl` directly against the cluster, never through git.
6. **Apply the Argo CD Application once**:
   ```sh
   kubectl apply -f argocd/trmnl-ns-departures-application.yaml
   ```
   From here, Argo CD syncs `k8s/` automatically on every push to the
   Forgejo mirror (which itself pulls from GitHub on its own schedule/webhook).

### Optional: test it locally first

```powershell
$env:NS_API_KEY="your-key"
$env:TRMNL_WEBHOOK_URL="https://trmnl.com/api/custom_plugins/your-uuid"
$env:STATIONS="Utrecht Zuilen,Amsterdam Zuid,Amsterdam Bijlmer ArenA,Utrecht Centraal"
$env:DEBUG="1"
node aggregator/index.js
```

Check stderr for the raw NS responses if destinations/times/tracks look
wrong, and adjust the field mapping in `aggregator/index.js` (`fetchDepartures`)
to match what you actually see.

### Triggering a run / checking it worked

Once Argo CD has synced, trigger an immediate run instead of waiting for the
schedule (via SSH on the server, or an OIDC kubeconfig from `wire-k3s-oidc`):

```sh
kubectl create job --from=cronjob/trmnl-ns-departures -n trmnl trmnl-ns-departures-manual-1
kubectl logs -n trmnl -l job-name=trmnl-ns-departures-manual-1 --follow
```

## 4. Adjust stations later

Edit `STATIONS` in [`k8s/configmap.yaml`](k8s/configmap.yaml) (comma-separated,
full or partial Dutch station names - the script resolves them against NS's
own station list, so "Utrecht Centraal" or just "Utrecht C" both work), commit
and push - Argo CD picks it up once the Forgejo mirror syncs.

## Files

```
aggregator/              Node.js script + Dockerfile (no npm dependencies)
k8s/                     Namespace, ConfigMap, CronJob, SECRETS.md (manual secrets)
argocd/                  Argo CD Application CR (apply once, by hand)
.github/workflows/       Builds and pushes the image to the Forgejo registry
trmnl-templates/         Liquid markup for TRMNL's 4 layout slots
```
