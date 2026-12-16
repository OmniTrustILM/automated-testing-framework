# Throw-away ILM environment

One ILM on a local kind cluster, built from nothing and deleted after use. It is for the tests that cannot run on a
shared environment: they stop containers, restart pods or need a fresh install. How it was chosen and measured:
[#165, spike result](https://github.com/OmniTrustILM/automated-testing-framework/issues/165#issuecomment-7202783276).
The nightly job that will use it: [#172](https://github.com/OmniTrustILM/automated-testing-framework/issues/172).

## What comes up

- kind cluster `throwaway-ilm` (one node), the upstream operators and the ILM operator at a pinned commit
  (`OPERATOR_REF` in `up.sh`);
- the ILM Platform on the `develop-latest` images, resolved to digests at start (`resolve-digests.py`), so every pod
  of one run uses the same build;
- the connectors the timestamping tests need: common credential provider, software cryptography provider, EJBCA NG
  connector (pinned to `1.13.1`, the last release with the v1 interface), timestamp formatting connector (private image);
- an own NTP server (`ntp/`) and an own EJBCA CE (`ejbca.yaml`, set up by `ejbca-setup.sh`);
- a Traefik edge with client certificates at `https://ilm.kind.local:30443`, published on `127.0.0.1` only
  (`edge/`);
- the objects the tests expect to find and never create themselves (`bootstrap.py`): approved connectors, the EJBCA
  authority, a vault instance, the EJBCA roots trusted. A second run finds them and changes nothing.

It takes about 10–11 minutes on a standard GitHub runner (4 CPU, 16 GB) and leaves about 8 GB free.

## What it needs

- Docker, [kind](https://kind.sigs.k8s.io/) v0.33.0 or later, kubectl, helm, python3, openssl, curl.
- The read-only pull login for the private images: `ILM_PRIVATE_PULL_USERNAME` and `ILM_PRIVATE_PULL_PASSWORD`.
  Without it `up.sh` stops at once. The login is in the cluster only until the private images are on the node, then
  `up.sh` deletes it.

## Run it locally

```bash
OUT=$HOME/throwaway-ilm-out ILM_PRIVATE_PULL_USERNAME=... ILM_PRIVATE_PULL_PASSWORD=... ./throwaway-ilm/up.sh
./throwaway-ilm/edge/edge-check.sh "$HOME/throwaway-ilm-out"   # exits 1 if the edge answers anything unexpected
./throwaway-ilm/atf-env.sh "$HOME/throwaway-ilm-out"           # writes atf.env for the tests (REG_ENV_FILE)
```

The tests reach the edge by name. Either map `ilm.kind.local` to `127.0.0.1` in `/etc/hosts`, or load the preload
that resolves only this name, without changing the machine:

```bash
cd czertainly-e2e
NODE_OPTIONS="--require $PWD/../throwaway-ilm/dns-preload.cjs" REG_ENV_FILE=$HOME/throwaway-ilm-out/atf.env npm run test:smoke
```

Delete it when done: `kind delete cluster --name throwaway-ilm`, then remove the `OUT` directory. Only one runs on a
machine at a time: port 30443 is fixed in `kind-config.yaml`, so delete the previous one before you start again.

## What is in `OUT`

| File | What it is |
|---|---|
| `kubeconfig` | access to the kind cluster |
| `edge-ca.pem` | the CA the edge and Core trust |
| `admin.crt`, `admin.key` | the admin's client certificate and key |
| `admin-password` | the local `admin` password |
| `ilm-ra.p12`, `ra-p12-password` | the EJBCA RA bundle the EJBCA connector uses, and its password |
| `ManagementCA.pem`, `<CA>.pem` | the EJBCA CA certificates |
| `atf.env` | the ATF env file, with the passwords above in it |
| `times.log` | how long each phase took |

The keys and passwords are written with mode 600. They are valid only for this cluster, but do not commit or share
the directory.

## On GitHub

`.github/workflows/throwaway-ilm.yml` brings the environment up, checks the edge, writes the env file and runs the
timestamping block on it (`czertainly-e2e/tests/timestamping/README.md`):

- every night at 01:17 UTC on `main` (see "Nightly" below);
- by hand (Actions → Throw-away ILM → Run workflow; tick `nightly` to run it the nightly's way);
- on every pull request that changes `throwaway-ilm/`, the workflow itself, or the timestamping block, its components
  helpers, the tier code and row filters, the run preparation, the kubectl runner or the dev-block runner.

The env file sets `TIER_KIND=kind`, so the block's first project proves the cluster is this run's own kind cluster on
a GitHub-hosted runner before any row stops a component; a failed proof fails the run. The rows that stop the NTP
server, the time-quality monitor and the two connectors run here with `TSA_ALLOW_DISRUPTION=true`. After the block,
`kind-rows-ran.py` fails the run when the report misses the kind proof or one of the six rows by name, or skips a row of
the proof, `00-environment`, `50-time-quality` or `55-connector-outage`.

The pull login comes from the repository secrets `ILM_PRIVATE_PULL_USERNAME` and `ILM_PRIVATE_PULL_PASSWORD`, given to
the bring-up step only. Pull requests from forks get no secrets, so their run stops at once with "No pull login for the
private images". A failed run prints pod states and events, never the logs of the private containers. Only the
nightly uploads an artifact, encrypted: `OUT` and the test results hold keys and tokens.

### Nightly

The scheduled run (and a manual run with `nightly` ticked) differs in four ways:

- **Operator from one commit.** `operator-at-main.sh` takes the newest commit of operator `main` whose image
  `develop-<sha>` is published, and the upstream-operators script, the chart and the image all come from it. Pull requests
  and normal manual runs keep the pinned `OPERATOR_REF`, chart `0.0.0` and `develop-latest`. Platform images are
  `develop-latest` resolved to digests in both. kind, Traefik and EJBCA are pinned by hand in the scripts. A commit that
  changes only the operator's chart publishes no image, so the nightly keeps the previous commit (and its chart) until
  the next commit with code.
- **Quiet public log.** Error texts and captured output can hold replies of private components, and this repository's
  logs are public. The bring-up output goes to `up.log`, the test output to `run.log` and the diagnostics to
  `diagnostics.txt`, all in the pack; the log
  shows only each test's title and status (`junit-summary.py`) and the kind-row check.
- **Encrypted pack.** `nightly-pack.sh` packs `czertainly-e2e/test-results/` (with the TSA queries and replies),
  `czertainly-e2e/playwright-report/`, `up.log`, `run.log`, `diagnostics.txt`, `versions.txt` (what was installed: operator commit
  and image, upstream operators, kind, Traefik, the Platform's image digests, and before packing the image and digest
  of every container in the cluster) and `times.log`, never the keys, passwords,
  kubeconfig or env file in `OUT`. It encrypts the pack with [age](https://age-encryption.org) to every public key in
  `nightly-recipient.pub` (one per line, `#` comments allowed: the Lead QA's and the Testkube report's) and uploads it as `nightly-<date>` for 2 days, after a failed run too. Parts the run did not
  leave are named in `MISSING`.
- **Results go to Testkube.** A report workflow in Testkube takes the pack of the scheduled run on `main` only, decrypts it
  with the private key, which is not in GitHub, and stores the reports (#172). See "Report in Testkube".

To read a pack by hand, with the private key: `age -d -i nightly.key nightly.tar.age | tar -x`. A new key pair:
`age-keygen -o nightly.key` keeps the private key in `nightly.key` and prints the public line (`age-keygen -y nightly.key`
prints it again); only that `age1…` line goes into `nightly-recipient.pub`. Use age 1.3 or newer and plain `age-keygen`:
its keys are post-quantum (`age1pq1…`), and age cannot encrypt to a post-quantum and a classic key at once, so
`nightly-pack.sh` refuses such a mix by name.

### Report in Testkube

Every morning the Testkube workflow `nightly-throwaway-report` runs the scripts in `report/`, one step each. Its
definition is in the team's private repository; it names no secret here.

1. `fetch.py` (the only step with secrets: a read-only GitHub token and the report's age key; the workflow pins this file
   by its sha256, so a change here needs a change there too) finds the newest run of `throwaway-ilm.yml` that is a
   scheduled run of `main` in this repository, started on the current UTC day and less than 20 h ago, completed, with
   one artifact `nightly-*`. It downloads the zip with the token on GitHub's API only, not on the redirect to the blob
   store, and decrypts it. It writes `status.json`, whose state is `ok` or one of `no-run`, `running`, `no-artifact`,
   `bad-pack`, `stale`, `github-auth`, `github-error`, `report-error`, with a one-line reason.
2. `unpack.py` extracts the pack: regular files and directories only, inside its folder, at most 2000 files and
   100 MB; otherwise nothing is extracted and the state becomes `bad-pack`.
3. `card.py` builds the Teams card (titles as plain text, links only from Testkube and the run id); the workflow posts it.
4. `index.py` writes the Report index (`reports/index.html`, everything escaped).
5. `verdict.py` makes the execution green only for state `ok`, a readable JUnit with no failure, every kind row run
   (`kind-rows-ran.py`) and the nightly's GitHub run ended in success. The card uses the same rule (`results.green`).

The age key secret holds only the `AGE-SECRET-KEY-…` line of the key file, with no space around it. A secret field
that joins lines turns the whole file (comment lines plus key) into one line, and age finds no key in it: the report
says `bad-pack` although the pack is fine. Seen on the first live run; the key line alone works.

The JUnit reaches Test Insights from the stored artifacts; Test Insights groups by UTC day, so the nightly starts after
00:00 UTC and the report runs the same UTC day. The tests (`test_*.py`, a fake GitHub API and a real age key) run in
"Script verdicts": `REQUIRE_AGE=1 python3 -I -m unittest discover -s throwaway-ilm/report -t throwaway-ilm/report`.

## Traps worth knowing

The spike result lists them with their reasons; the scripts carry a comment where each one is handled. The ones that
bite first:

- The kubelet's `NeverVerify` pull policy (`kind-config.yaml`): without it a recreated Core pod cannot get the private
  image back once the pull login is deleted.
- Requests must reach the edge from outside the pod, never through `kubectl port-forward`: Core treats `127.0.0.1` as
  its own system user (`kind-config.yaml`, `edge/traefik-values.yaml`).
- Password logins need the workaround for OmniTrustILM/operator#74 (`bootstrap.py`); remove it when that is fixed.
