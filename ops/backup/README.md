# Off-site database backup

Railway backs the production database up every day — into the same Railway
account that holds the database. Whoever gets into that account, or closes it,
or is locked out of it, has the data and every backup of it at once.

This keeps a second copy somewhere else, and **restores every copy it takes**
to prove it can be restored.

## What runs

`.github/workflows/db-backup.yml`, every day at 04:17 Johannesburg time and
whenever it is started by hand (Actions → Database backup → Run workflow).

| Job | What it does |
| --- | --- |
| **Back up production** | `pg_dump` of the production database, encrypted with AES-256, uploaded to a bucket. Beside it goes a *manifest*: for every table, the number of rows and a fingerprint of their contents, recorded in the same database snapshot as the dump. |
| **Restore it and compare** | Starts an empty Postgres, restores the backup just taken, recomputes the manifest and compares. Every table must match exactly — row count *and* contents. This job is never given the production connection string. |

If either job fails GitHub emails the owner of the workflow. **A red run is the
alarm.** It means either last night's backup was not taken, or it was taken and
cannot be restored — both are worth knowing the same morning.

Scheduled workflows only run from the default branch, so this starts once it
is on `main` and the secrets below exist.

## One-time setup

Nobody but you can do these: they need accounts and secrets that must not pass
through a chat or a commit.

**1. A bucket that is not on Railway.** Any S3-compatible provider — AWS S3,
Backblaze B2, Cloudflare R2, Wasabi. Private. Then:

- turn on **versioning** (or object lock), so that a stolen key can overwrite a
  backup but cannot destroy the earlier ones;
- add a **lifecycle rule** deleting objects after 90 days — the scripts never
  delete anything, on purpose, so retention is the bucket's job;
- create an **access key limited to this one bucket**.

**2. A read-only database login for the backup** (recommended). The workflow
needs to read everything and write nothing. Giving it the application's own
connection string would give anyone who got hold of the GitHub secret the power
to change the database as well as read it. In the Railway database console:

```sql
CREATE ROLE backup_reader LOGIN PASSWORD '<a long random password>';
GRANT pg_read_all_data TO backup_reader;
```

The connection string is then the database's **public** URL with that user and
password in place of the application's.

**3. A passphrase.** Long and random; a password manager will generate one.
**Keep a copy somewhere that survives losing GitHub and Railway both** — a
password manager, and printed in a safe. A backup without its passphrase is a
locked box with no key, and there is no recovering it.

**4. Seven repository secrets** (GitHub → Settings → Secrets and variables →
Actions):

| Secret | What goes in it |
| --- | --- |
| `BACKUP_DATABASE_URL` | The connection string from step 2. |
| `BACKUP_PASSPHRASE` | The passphrase from step 3. |
| `BACKUP_S3_BUCKET` | The bucket's name. |
| `BACKUP_S3_ENDPOINT` | The provider's S3 endpoint URL. Leave unset for AWS itself. |
| `BACKUP_S3_REGION` | The bucket's region. `auto` for R2; leave unset to use `us-east-1`. |
| `BACKUP_S3_ACCESS_KEY_ID` | The access key from step 1. |
| `BACKUP_S3_SECRET_ACCESS_KEY` | Its secret. |

**5. Run it once by hand** and watch both jobs go green. Until that has
happened, none of this has been proved against the real database.

## Restoring for real

On any machine with Node, the Postgres client tools of the server's version,
`gpg` and the AWS CLI. Restore into a **new, empty** database — never over the
damaged one; that is the evidence.

```bash
git clone <this repository> && cd SVCapital
(cd server && npm ci --omit=dev)

export BACKUP_PASSPHRASE='…'                 # from your password manager
export BACKUP_S3_BUCKET='…' BACKUP_S3_ENDPOINT='…'
export AWS_ACCESS_KEY_ID='…' AWS_SECRET_ACCESS_KEY='…'
export VERIFY_DATABASE_URL='postgresql://…'  # an admin login on the NEW server
export KEEP_RESTORED=1                       # keep the database it restores
# export BACKUP_KEY='svcapital/2026/12/20261208T021700Z'   # a particular one; default is the newest

node ops/backup/restore-verify.cjs
```

It prints `RESTORE VERIFIED`, the table and row counts and the wallet and
transaction totals, and leaves a database called `restore_verify_…` on that
server. Point the application's `DATABASE_URL` at it.

Everything in the database comes back, including uploaded KYC documents, which
are stored in it.

## What this does not cover

- **Railway's environment variables** — `JWT_SECRET`, the payment and email
  provider keys. They are not in the database. Keep a copy in a password
  manager; a restored database is no use without them.
- **The few minutes since the last backup.** This is a daily copy. Railway's
  own daily backups are a second copy while the account is intact; if the account is what was lost, up to a day of transactions has to
  be rebuilt from the payment provider's records and bank statements.
- **The database's public endpoint.** The backup reaches the database over the
  public TCP endpoint Railway already exposes. That endpoint is open to the
  internet behind the database password alone; a long random password matters
  there whether or not this workflow exists.

## The scripts

| File | |
| --- | --- |
| `backup.cjs` | Takes one backup. |
| `restore-verify.cjs` | Restores one and proves it matches. |
| `lib.cjs` | The manifest, encryption and storage both share. |
| `server-major.cjs`, `install-pg-client.sh` | Match the client tools to the server's version. |

`server/scripts/check-db-backup.cjs` runs the pair against a scratch database
on every run of the check suite, including a backup taken while the database
is being written to, and every way a restore should be refused.
