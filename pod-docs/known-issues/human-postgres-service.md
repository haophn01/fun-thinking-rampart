# The human's own Postgres service runs on this machine; never stop its processes

**What happens:** this machine runs the human's own PostgreSQL 14 as the Windows service `postgresql-x64-14.0` (from AccessData, unrelated to Rampart). It listens on **5432**. The service process is `pg_ctl.exe runservice -N "postgresql-x64-14.0" -w -D "C:\pgData140\"`, and its `postgres.exe` children serve the port. A scan for `pg_ctl` or `postgres` processes finds these alongside an engineer's own scratch Postgres. On 2026-11-30 an engineer (shop-mode X1) took the service's `pg_ctl` for its own hung `pg_ctl -w start` and tried to stop it. The stop didn't take effect: the service stayed Running, with the same pid, and 5432 kept serving. Stopping it would have taken down the human's other software.

**Rule for every slice on this machine:**
- Never stop, kill or signal a process you didn't start.
- Record the pid of each process you start (the listener's pid from `netstat -ano -p tcp`, or `$!`), and stop only that pid.
- Stop your own Postgres with `pg_ctl -D <your data folder> stop`, never by process name.
- Stay off port 5432.
- A scratch Postgres goes in a throwaway Docker container (`postgres:17.12`, pinned in `docker-compose.yml`) or a bundled-zip cluster in a temp folder, on a port in your slice's range.

**Related:** from bash, `pg_ctl … -w start` with its output piped never returns. Redirect its output to a file instead (`-l <file>`, and `> /dev/null`).
