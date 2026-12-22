# Polkadex payout bot

Staking rewards on Polkadex are not paid automatically. Someone has to send a payout for every era, and rewards that stay unpaid for 84 eras (about 84 days) are lost. This bot does that for you. It runs on your own server, checks the chain every 30 minutes, and pays out what is owed to your validators, oldest era first. A payout also pays that validator's nominators.

Anyone may send a payout. The rewards always go to the validator and its nominators, never to the account that sends it. The bot's own account only pays the transaction fees.

## What it does, and what it will not do

- It starts in **dry run**: it reads the chain, lists what it would pay, and sends nothing. It loads no key in dry run. Look for `Dry run: nothing was signed or sent.` in the log.
- It pays with `staking.payoutStakersByPage`, several payouts in one `utility.forceBatch`, split so each part fits in a block. If one payout in a part fails (for example someone else paid it a moment earlier), the others in that part still go through.
- It never pays twice. It reads from the chain which pages are paid before every part. A rerun, a restart or a second operator paying the same validator can at worst send one payout that fails with `AlreadyClaimed` and costs its small fee.
- It skips validators that are no longer bonded: the chain cannot pay their rewards.
- It stops sending when the fee account's free balance would fall below `minFreeBalance`, and when today's fees (UTC) would go over `maxFeePerDay`.
- It refuses to run when the chain is not the one in `genesisHash`, when an endpoint is not `wss://`, when the key file can be read by other users, when the key does not match `feeAddress`, or when the fee account is a stash or a controller.
- It reads chain state only. It does not use the explorer's database or API, and it sends nothing anywhere except signed payouts to your own endpoints.

## 1. Create a separate fee account

Create a new account in your wallet and use it for nothing else. Never use a stash, a controller or an account that holds your funds. Whoever has this key can spend only what is in this account.

Send it a few PDEX. One payout costs about 0.015 PDEX and a part of four about 0.028 PDEX. The existential deposit is 1 PDEX, and the bot keeps at least `minFreeBalance` (2 PDEX by default) in the account.

## 2. Put the config and the key on your server

Make a folder for the bot, for example `$HOME/payout-bot`, and put two files in it.

`payout-bot.config.json`: start from `payout-bot.config.example.json` in this folder, or build it on the explorer's Validate page under "Set up automatic payouts". Put your validator stash addresses in `validators`. Leave `dryRun` as `true` for now.

`fee-account.key`: the fee account's secret phrase (mnemonic) as one line. Create it on the server, not on a website, and make it readable only by you:

```sh
cd "$HOME/payout-bot"
nano fee-account.key        # paste the phrase, save
chmod 600 fee-account.key
```

The bot refuses a key file that other users can read. It never prints the phrase, never writes it to the status file, and never puts it in an error message. A `0x` seed of 32 bytes on one line also works, and so does a polkadot{.js} JSON keystore with its password in a separate file named in `keyPasswordFile` (also `chmod 600`). Instead of a file you can name an environment variable in `keyEnv`; the bot reads it once and removes it from its environment.

Check the file before starting:

```sh
node payout-bot/index.js --config "$HOME/payout-bot/payout-bot.config.json" --check-config
```

It prints `Config OK`, or `Config error:` and what is wrong. It does not connect to anything.

## 3. Start the bot

With Docker, from a copy of this repository:

```sh
git clone <repository> pdexplorer && cd pdexplorer
docker build -f payout-bot/Dockerfile -t polkadex-payout-bot .
sudo chown -R 1000:1000 "$HOME/payout-bot"
docker run -d --name polkadex-payout-bot --restart on-failure --stop-timeout 660 -v "$HOME/payout-bot:/bot" polkadex-payout-bot --config /bot/payout-bot.config.json
```

The image runs as the unprivileged user `node` (uid 1000), so the folder must belong to that uid. `--stop-timeout 660` gives the bot 11 minutes to finish a part it already sent when you stop it; Docker's default of 10 seconds would kill it during the wait.

[`--restart on-failure`](https://docs.docker.com/engine/containers/start-containers-automatically/) restarts after a nonzero exit without a retry limit. A normal stop exits 0 and is not restarted. This policy does not start the container after a Docker daemon restart. Validate the config first, monitor the logs and `/health`, and stop the container to fix a repeated config or key error. `docker-compose.example.yml` uses the same policy. The bot is separate from the explorer's Compose services.

With Node 22:

```sh
git clone <repository> pdexplorer && cd pdexplorer && npm ci
node payout-bot/index.js --config "$HOME/payout-bot/payout-bot.config.json"
```

Without `--once` the bot keeps running and checks every `checkEveryMinutes`. With `--once` it does one run and exits, for cron:

```cron
17 */6 * * * cd /path/to/pdexplorer && node payout-bot/index.js --once --config /home/you/payout-bot/payout-bot.config.json >> /home/you/payout-bot/bot.log 2>&1
```

## 4. Check the log, then go live

Run `docker logs -f polkadex-payout-bot` and look for `dry_run_part` lines (what it would pay, with the estimated fee) and `Dry run: nothing was signed or sent.`

When the list looks right, edit the config: set `"dryRun": false` and fill in `feeAddress` with the fee account's public address. Restart the bot (`docker restart -t 660 polkadex-payout-bot`). In live mode the log shows `part_submitted`, `part_finalized` and `run_done`.

To go back to dry run at any time, set `dryRun` to `true` again, or start the bot with `--dry-run`. No flag turns dry run off: only the config file can.

## The config file

Unknown keys, wrong types and values out of range are refused, so a typo never changes what the bot does. Amounts are PDEX as strings, for example `"0.5"`. Paths are relative to the config file's folder.

| Key | Default | Meaning |
|---|---|---|
| `configVersion` | required, `1` | The version of this format. |
| `network` | `"polkadex-mainnet"` | A label for logs and the status file. |
| `genesisHash` | required | The bot runs only on the chain with this genesis hash. Mainnet: `0x3920bcb4960a1eef5580cd5367ff3f430eef052774f78468852f7b9cb39f8a3c`. |
| `rpc` | `["wss://rpc.polkadex.ee"]` | 1 to 5 endpoints, tried in order. Each must be `wss://`. |
| `allowLocalWs` | `false` | Set to `true` to allow `ws://` to your own node on this machine (the loopback address, `localhost` or `[::1]`). |
| `mode` | `"list"` | `list` pays for `validators` only. `all` pays for every validator with rewards owed. |
| `validators` | `[]` | Validator stash addresses (Polkadex format). Required in `list` mode, empty in `all` mode. Up to 256. |
| `dryRun` | `true` | `true`: read, plan and log only. Only `false` here makes the bot send. |
| `feeAddress` | `""` | The fee account's public address. Required when `dryRun` is `false`. |
| `keyFile` | `""` | The file with the fee account's secret. |
| `keyPasswordFile` | `""` | The password file for a JSON keystore. |
| `keyEnv` | `""` | The name of an environment variable with the secret, instead of `keyFile`. |
| `minFreeBalance` | `"2"` | Send nothing when the free balance minus the next fee would be below this. |
| `maxFeePerDay` | `"1"` | Most PDEX spent on fees per UTC day. At most 100. |
| `maxCallsPerRun` | `28` | Most payouts sent in one run (1 to 300). |
| `checkEveryMinutes` | `30` | Minutes between checks when looping (5 to 1440). |
| `statusFile` | `"./payout-bot.status.json"` | The status file. |
| `healthPort` | `0` | `0`: off. Otherwise `GET /health` at this port, on the loopback address only. |
| `logLevel` | `"info"` | `debug`, `info`, `warn` or `error`. |

## Status file and health check

The status file (mode 600) says what the bot last did: `state` (`ok`, `dry-run`, `stopped-balance`, `stopped-fee-cap`, `partial` or `error`), what is owed, what the last run paid, the fee account's balance and today's fees. The bot keeps today's fee total and the last era it finished in it, so the daily fee limit holds across restarts. If the file is damaged, the bot treats today's fees as already at `maxFeePerDay` and pays nothing until the next UTC day: delete the file after checking the log if you want it to start fresh.

A lock file next to it (`payout-bot.status.json.lock`) stops a second bot from using the same status file. It holds a random token and a time the bot refreshes every minute. A lock older than 5 minutes can be taken over. Loop startup waits up to 6 minutes for a stale lock left by a killed process; `--once` refuses a fresh lock immediately. Crash handling saves pending intent and releases its lock. A bot that loses ownership stops sending and writing status, then exits 1.

The status file also remembers payouts that failed for a reason other than "already paid": such a payout is not sent again in the same era, and is tried once more in the next era, after the new payouts, so it never holds up the others. A validator whose payout failed with `NotStash` is skipped for the rest of that era.

With `healthPort` set, `GET /health` answers 200 with the status when the last check is recent and the state is `ok` or `dry-run`, and 503 otherwise. Use it with your monitoring. The listener is on the loopback address only. Run with Node, ask it with `curl http://127.0.0.1:<port>/health`. In Docker the loopback address is the container's own, so a port mapping does not reach it; ask from inside the container instead:

```sh
docker exec polkadex-payout-bot wget -qO- http://127.0.0.1:<port>/health
```

`wget` exits non-zero on a 503, so the same line works as a Docker `HEALTHCHECK` or in a monitoring script. Reading the status file itself works too.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Done, or nothing to do (dry run included). |
| 1 | Unexpected error, or a chain read failed, or another bot holds the status file. Nothing was sent on a guess. |
| 2 | The config is invalid. |
| 3 | The key or the fee account was refused. |
| 4 | The chain was refused: wrong genesis hash, no endpoint answered, or a missing call. |
| 5 | Stopped by `minFreeBalance` or `maxFeePerDay` with work left. |
| 6 | Partial: a payout failed (other than already paid), a part was not confirmed or was refused by the node, or a part could not be planned. |
| 7 | Looping only: the chain did not answer for 3 checks in a row and 3 reconnects through the `rpc` list failed. The restart policy starts the bot fresh. |

When looping, 2, 3, 4 and 7 end the bot, as do a crash, lost lock or failed status write (exit 1). Other outcomes are logged, written to the status file and retried at the next check. Repeated failed payout reads trigger a reconnect even if the era query works. After every reconnect the bot checks the genesis hash again.

## Stopping the bot

On SIGTERM or SIGINT (`docker stop`, Ctrl+C) the bot stops starting new parts. A part it already sent is waited for until it is finalized (up to 10 minutes) or recorded as unconfirmed; then it writes the status file and exits 0. A dry run stops after the part it is planning.

Before a part is sent, the status file must save its hash, entries, estimated fee and last possible inclusion block. A failed write stops the bot before broadcast. Restart restores that pending record and sends nothing until its mortality passes. A pending fee stays reserved across UTC midnight; finalization counts the actual fee on the day it is observed, and definite rejection removes the reservation. A timed-out part remains conservatively charged because its inclusion is unknown.

On an unexpected error the bot writes one fixed line (`The payout bot stopped after an unexpected error.`, without details that could carry a secret), sets the status to `error`, starts no new part and exits 1.

## Log lines

One JSON object per line: `ts`, `level`, `event`, `msg` and details. Events: `start`, `config_loaded`, `chain_connected`, `era_check`, `owed_found`, `validator_not_bonded`, `part_planned`, `dry_run_part`, `part_submitted`, `part_finalized`, `call_already_claimed`, `call_failed`, `part_unconfirmed`, `part_rejected`, `chain_reconnect`, `stopped_balance`, `stopped_fee_cap`, `balance_high`, `status_unreadable`, `run_done`, `refused`, `error`.

Things to act on:

- `stopped_balance`: top up the fee account.
- `stopped_fee_cap`: the day's fee limit is reached; the bot continues the next UTC day. Raise `maxFeePerDay` if this happens every day.
- `balance_high`: the fee account holds more than 30 days of `maxFeePerDay`. Move the excess out; the key on the server should guard little money.
- `validator_not_bonded`: that stash stopped staking, so its unpaid rewards cannot be paid.
- `call_failed`: a payout failed for a reason other than "already paid". The log line names the validator, era, page and error.
- `part_unconfirmed`: a part was sent but not seen in a finalized block within 10 minutes. The bot waits until that transaction can no longer be included (64 blocks) before it sends again.
