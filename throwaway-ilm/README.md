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
  connector, timestamp formatting connector (private image);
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

- by hand (Actions → Throw-away ILM → Run workflow);
- on every pull request that changes `throwaway-ilm/`, the workflow itself, or the timestamping block, its components
  helpers, the tier code and row filters, the run preparation, the kubectl runner or the dev-block runner.

The env file sets `TIER_KIND=kind`, so the block's first project proves the cluster is this run's own kind cluster on
a GitHub-hosted runner before any row stops a component; a failed proof fails the run. The rows that stop the NTP
server, the time-quality monitor and the two connectors run here with `TSA_ALLOW_DISRUPTION=true`. After the block,
`kind-rows-ran.py` fails the run when the report misses the kind proof or one of the six rows by name, or skips a row of
the proof, `00-environment`, `50-time-quality` or `55-connector-outage`.

The pull login comes from the repository secrets `ILM_PRIVATE_PULL_USERNAME` and `ILM_PRIVATE_PULL_PASSWORD`, given to
the bring-up step only. Pull requests from forks get no secrets, so their run stops at once with "No pull login for the
private images". A failed run prints pod states and events, never the logs of the private containers. No artifacts
are uploaded: `OUT` and the test results hold keys and tokens.

## Traps worth knowing

The spike result lists them with their reasons; the scripts carry a comment where each one is handled. The ones that
bite first:

- The kubelet's `NeverVerify` pull policy (`kind-config.yaml`): without it a recreated Core pod cannot get the private
  image back once the pull login is deleted.
- Requests must reach the edge from outside the pod, never through `kubectl port-forward`: Core treats `127.0.0.1` as
  its own system user (`kind-config.yaml`, `edge/traefik-values.yaml`).
- Password logins need the workaround for OmniTrustILM/operator#74 (`bootstrap.py`); remove it when that is fixed.
