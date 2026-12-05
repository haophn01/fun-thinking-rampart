// The trust downloads of an installed Rampart, checked the way another computer would use them
// (pod-ci.yml's package job, after tests/installed/wizard.spec.ts).
//
// The browser run saved the wizard's two downloads, "Download for Windows" (the `.cmd`) and
// "Download for Mac" (the `.crt`), into RAMPART_TRUST_DOWNLOADS. Here a client that trusts
// nothing but the root those files carry reaches Rampart by every name Setup gave it, with name
// checks, and a client without it is refused.
//
// It runs only on a CI windows runner (CI=true, RUNNER_OS=Windows) with Rampart installed by
// Setup.exe; with RAMPART_TRUST_DOWNLOADS set anywhere else the file fails before anything runs.
import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { request } from 'node:https';
import { isIPv4 } from 'node:net';
import { join, win32 } from 'node:path';
import { checkServerIdentity, type PeerCertificate } from 'node:tls';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const REFUSAL = 'refusing to run the installed trust checks outside CI';

/**
 * The folder of saved downloads, or null to skip: only a CI windows runner, where Setup.exe
 * installed Rampart, runs these checks. Set anywhere else, it is an error, not a skip.
 */
function downloadsFor(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  const dir = env.RAMPART_TRUST_DOWNLOADS ?? '';
  if (dir === '') return null;
  if (env.CI !== 'true' || env.RUNNER_OS !== 'Windows' || platform !== 'win32') {
    throw new Error(
      `RAMPART_TRUST_DOWNLOADS is set, but this isn't a CI windows runner (CI=true and ` +
        `RUNNER_OS=Windows): ${REFUSAL}`,
    );
  }
  return dir;
}

/**
 * The PEM a trust `.cmd` writes: the lines its `( echo … ) > "%RAMPART_ROOT%"` block echoes, or
 * null when the file has no such block or echoes anything but PEM lines.
 */
function pemOfTrustFile(text: string): string | null {
  const lines = text.split('\r\n');
  const open = lines.indexOf('(');
  const close = lines.findIndex((line) => line === ') > "%RAMPART_ROOT%"');
  if (open === -1 || close <= open) return null;
  const echoed = lines.slice(open + 1, close).map((line) => /^echo (.*)$/.exec(line)?.[1]);
  if (
    echoed.some(
      (line) => line === undefined || !/^(?:-----[A-Z ]+-----|[A-Za-z0-9+/=]+)$/.test(line),
    )
  ) {
    return null;
  }
  return `${echoed.join('\n')}\n`;
}

/** A PEM's text with LF line ends and one final newline, to compare files as text. */
function normalPem(text: string): string {
  return `${text.replace(/\r\n/g, '\n').trim()}\n`;
}

describe('the trust guard and the Windows file', () => {
  it('the installed trust checks refuse to run outside CI', { timeout: 120_000 }, () => {
    const ci = { CI: 'true', RUNNER_OS: 'Windows' };
    expect(downloadsFor({}, 'win32')).toBeNull();
    expect(downloadsFor(ci, 'win32')).toBeNull();
    expect(downloadsFor({ ...ci, RAMPART_TRUST_DOWNLOADS: 'C:\\t' }, 'win32')).toBe('C:\\t');
    for (const [env, platform] of [
      [{ RAMPART_TRUST_DOWNLOADS: 'C:\\t' }, 'win32'],
      [{ RAMPART_TRUST_DOWNLOADS: 'C:\\t', CI: 'true' }, 'win32'],
      [{ RAMPART_TRUST_DOWNLOADS: 'C:\\t', RUNNER_OS: 'Windows' }, 'win32'],
      [{ RAMPART_TRUST_DOWNLOADS: 'C:\\t', CI: '1', RUNNER_OS: 'Windows' }, 'win32'],
      [{ RAMPART_TRUST_DOWNLOADS: 'C:\\t', ...ci }, 'linux'],
    ] as const) {
      expect(() => downloadsFor(env, platform), JSON.stringify(env)).toThrow(REFUSAL);
    }

    // And as vitest runs this file: set without CI, the file fails before any check runs.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !/^(CI|RUNNER_OS|GITHUB_ACTIONS)$/i.test(name) && !/^VITEST/i.test(name),
      ),
    );
    const child = spawnSync(
      process.execPath,
      [
        join(root, 'node_modules', 'vitest', 'vitest.mjs'),
        'run',
        '--project',
        'repo',
        'tests/repo/installer-https.test.ts',
        '-t',
        'after the download alone',
      ],
      {
        cwd: root,
        env: { ...env, RAMPART_TRUST_DOWNLOADS: join(root, 'no-such-folder'), NO_COLOR: '1' },
        encoding: 'utf8',
        timeout: 110_000,
      },
    );
    const output = `${child.stdout}${child.stderr}`;
    expect(child.status, output).not.toBe(0);
    expect(output).toContain(REFUSAL);
  });

  it('the Windows file is read for exactly the root it echoes', () => {
    const pem = [
      '-----BEGIN CERTIFICATE-----',
      'MIIBszCCAVmgAwIBAgIQ',
      'AbC+/9=',
      '-----END CERTIFICATE-----',
    ];
    const file = (body: string[]) =>
      ['@echo off', 'setlocal', '(', ...body, ') > "%RAMPART_ROOT%"', 'pause', ''].join('\r\n');
    expect(pemOfTrustFile(file(pem.map((line) => `echo ${line}`)))).toBe(`${pem.join('\n')}\n`);
    // Anything else inside the block, or no block, is no root.
    expect(pemOfTrustFile(file([...pem.map((line) => `echo ${line}`), 'echo & calc']))).toBeNull();
    expect(pemOfTrustFile(file([...pem.map((line) => `echo ${line}`), 'del x']))).toBeNull();
    expect(pemOfTrustFile(['@echo off', 'pause', ''].join('\r\n'))).toBeNull();
    expect(
      pemOfTrustFile(file(pem.map((line) => `echo ${line}`)).replace(/\r\n/g, '\n')),
    ).toBeNull();
    expect(normalPem('a\r\nb\r\n\r\n')).toBe('a\nb\n');
  });
});

// ---------------------------------------------------------------------------------------------
// The checks on the installed Rampart.

const dataDir = win32.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Rampart');
const system32 = (tool: string) =>
  win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', tool);

/**
 * The environment for Windows PowerShell, on its own modules: a PSModulePath from PowerShell 7
 * (the job's shell) makes its built-in ones (the Cert: drive, CIM) fail to load.
 */
function windowsPowerShellEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'),
  );
}

interface InstallFile {
  ports: { https: number };
  serverNames: string[];
  root?: { sha1: string; sha256: string };
}

interface Saved {
  windows: { file: string; zone: string | null };
  other: { file: string; zone: string | null };
  address: string;
}

interface Reached {
  status: number | null;
  error: string | null;
}

/**
 * GET /api/health on the installed Rampart's HTTPS port, by `name`: an address is dialled as
 * itself (no SNI), a name on loopback with the name as SNI. `ca` replaces Node's own roots when
 * given; `identity` is the name the certificate is checked against (the name itself by default).
 */
function health(
  name: string,
  port: number,
  ca: string[] | undefined,
  identity = name,
): Promise<Reached> {
  return new Promise((done) => {
    const req = request(
      {
        host: isIPv4(name) ? name : '127.0.0.1',
        ...(isIPv4(name) ? {} : { servername: name }),
        port,
        path: '/api/health',
        method: 'GET',
        agent: false,
        timeout: 30_000,
        ...(ca === undefined ? {} : { ca }),
        checkServerIdentity: (_host: string, cert: PeerCertificate) =>
          checkServerIdentity(identity, cert),
      },
      (response) => {
        response.resume();
        response.on('end', () => {
          done({ status: response.statusCode ?? null, error: null });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (error: NodeJS.ErrnoException) => {
      done({ status: null, error: error.code ?? error.message });
    });
    req.end();
  });
}

/** Errors a TLS client gives for a certificate it doesn't trust, or a name it doesn't match. */
const NOT_TRUSTED = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
]);

describe('the trust downloads on an installed Rampart', () => {
  const downloads = downloadsFor(process.env, process.platform);
  if (downloads === null) {
    it.skip('needs RAMPART_TRUST_DOWNLOADS on a CI windows runner', () => undefined);
    return;
  }

  it(
    'a fresh trust store trusts Rampart after the download alone',
    { timeout: 300_000 },
    async () => {
      const saved = JSON.parse(readFileSync(join(downloads, 'downloads.json'), 'utf8')) as Saved;
      const record = JSON.parse(
        readFileSync(win32.join(dataDir, 'config', 'install.json'), 'utf8'),
      ) as InstallFile;
      const cmdPath = join(downloads, saved.windows.file);
      const crtPath = join(downloads, saved.other.file);
      expect(existsSync(cmdPath), cmdPath).toBe(true);
      expect(existsSync(crtPath), crtPath).toBe(true);

      // The `.cmd` carries the same root as the `.crt` and the one Setup keeps for the downloads.
      const fromCmd = pemOfTrustFile(readFileSync(cmdPath, 'latin1'));
      expect(fromCmd, 'the .cmd echoes one PEM').not.toBeNull();
      const pem = fromCmd ?? '';
      expect(normalPem(readFileSync(crtPath, 'utf8'))).toBe(pem);
      expect(
        normalPem(readFileSync(win32.join(dataDir, 'config', 'trust', 'root.crt'), 'utf8')),
      ).toBe(pem);
      const rootCert = new X509Certificate(pem);
      expect(rootCert.ca).toBe(true);
      expect(rootCert.fingerprint256.replace(/:/g, '').toLowerCase()).toBe(record.root?.sha256);

      // A client that trusts only that root reaches Rampart by every name and address Setup gave,
      // each checked against the certificate.
      const port = record.ports.https;
      expect(record.serverNames.length).toBeGreaterThan(1);
      for (const name of record.serverNames) {
        expect(await health(name, port, [pem]), name).toEqual({ status: 200, error: null });
      }

      // Without it nothing trusts Rampart: neither Node's own roots nor an empty store.
      const first = record.serverNames[0] ?? '';
      for (const ca of [undefined, []]) {
        const refused = await health(first, port, ca);
        expect(refused.status, JSON.stringify(ca)).toBeNull();
        expect(NOT_TRUSTED.has(refused.error ?? ''), String(refused.error)).toBe(true);
      }
      // With it, the names still count: a name Setup didn't give is refused.
      const otherName = await health(first, port, [pem], 'not-rampart.example');
      expect(otherName).toEqual({ status: null, error: 'ERR_TLS_CERT_ALTNAME_INVALID' });
      const unserved = await health('not-rampart.example', port, [pem]);
      expect(unserved.status).toBeNull();
    },
  );

  // The `.cmd` itself, as a shop runs it: opened from Windows (a double-click), carrying the
  // internet zone's mark an emailed or downloaded file gets, on a runner that first stops trusting
  // Rampart for the whole machine (as another shop PC doesn't). A watcher on the runner's desktop
  // reports every window Windows shows, takes a screenshot of each, and answers the two questions
  // a shop answers: "Run" on the open-file warning, "Yes" on Windows' own question. The root must
  // then be in this user's Root store only, and Windows must trust Rampart again. It runs last:
  // the machine's store keeps the root removed.
  it(
    'the Windows file makes this user trust Rampart once Windows asks',
    { timeout: 300_000 },
    () => {
      const saved = JSON.parse(readFileSync(join(downloads, 'downloads.json'), 'utf8')) as Saved;
      console.log(`what the browser marked on its downloads: ${JSON.stringify(saved, null, 2)}`);
      const record = JSON.parse(
        readFileSync(win32.join(dataDir, 'config', 'install.json'), 'utf8'),
      ) as InstallFile;
      const sha1 = record.root?.sha1 ?? '';
      expect(sha1).toMatch(/^[0-9a-f]{40}$/);
      const certutil = (args: string[]) =>
        spawnSync(system32('certutil.exe'), args, {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 60_000,
        }).status;
      const userRoot = () => certutil(['-user', '-store', 'Root', sha1]);
      // Rampart's health by its address, as Windows itself judges it for this user (Windows
      // PowerShell's web client, on Windows' own certificate checks).
      const address = `${saved.address}/api/health`;
      const bySystemStore = () => {
        const asked = spawnSync(
          system32('WindowsPowerShell\\v1.0\\powershell.exe'),
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `try { 'status ' + (Invoke-WebRequest -UseBasicParsing -TimeoutSec 30 -Uri '${address}').StatusCode } catch { 'refused ' + $_.Exception.Message }`,
          ],
          { encoding: 'utf8', windowsHide: true, timeout: 90_000, env: windowsPowerShellEnv() },
        );
        return asked.stdout.trim();
      };

      // This runner becomes "another computer": Setup trusted the root for the whole machine,
      // so that is removed first, and Windows no longer trusts Rampart here.
      expect(certutil(['-store', 'Root', sha1]), 'Setup trusted it for the machine').toBe(0);
      expect(certutil(['-delstore', 'Root', sha1])).toBe(0);
      expect(userRoot(), 'not yet trusted for this user').not.toBe(0);
      expect(bySystemStore()).toMatch(/^refused /);

      // A copy of the download with the internet zone's mark, as an emailed file has.
      const work = mkdtempSync(join(tmpdir(), 'rampart-trust-run-'));
      const cmd = join(work, saved.windows.file);
      copyFileSync(join(downloads, saved.windows.file), cmd);
      writeFileSync(
        `${cmd}:Zone.Identifier`,
        `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${saved.address}/api/ops/trust/windows\r\n`,
      );
      const watcher = join(work, 'watch.ps1');
      writeFileSync(watcher, WATCHER);
      const shots = join(root, 'test-results', 'installed', 'screens');
      mkdirSync(shots, { recursive: true });
      const ran = spawnSync(
        system32('WindowsPowerShell\\v1.0\\powershell.exe'),
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          watcher,
          '-Target',
          cmd,
          '-Shots',
          shots,
          '-Sha1',
          sha1,
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 240_000, env: windowsPowerShellEnv() },
      );
      const said = `${ran.stdout}${ran.stderr}`;
      console.log(`what Windows showed when the file was opened:\n${said}`);
      expect(ran.status, said).toBe(0);
      // Windows asked once, and the shop's Yes added the root for this user.
      expect(said.match(/^asked: Security Warning$/gm), said).toHaveLength(1);
      expect(userRoot(), said).toBe(0);
      // For this user only: the machine's store is untouched, and Windows now trusts Rampart.
      expect(certutil(['-store', 'Root', sha1])).not.toBe(0);
      expect(bySystemStore()).toBe('status 200');
    },
  );
});

/**
 * The desktop watcher (Windows PowerShell): opens `-File` as a double-click does, then for up to
 * 120 s lists each new window on the desktop (title, class, program) with a screenshot, answers
 * "Run" on the open-file warning and "Yes" on Windows' "Security Warning" question, and ends
 * once the root `-Sha1` is in this user's Root store and the file's window waits at its pause.
 * A posted click can be lost when it reaches a dialog still setting itself up (seen on runner
 * image 20261123.321.1: "Open File - Security Warning" stayed open after its Run), so a box still
 * showing 3 s after an answer is pressed again, alternating the dialog's own WM_COMMAND with the
 * button's BM_CLICK. Only the processes it started are stopped. Its lines: `window: …`,
 * `asked: …` (once per box), `pressed again: …`, `done`.
 */
const WATCHER = String.raw`param([string]$Target, [string]$Shots, [string]$Sha1)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Desk {
  public delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, Each f, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static string Text(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  public static string Kind(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  public static uint Owner(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  public static List<IntPtr> Windows() { var l = new List<IntPtr>(); EnumWindows((h, x) => { if (IsWindowVisible(h)) l.Add(h); return true; }, IntPtr.Zero); return l; }
  public static List<IntPtr> Children(IntPtr p) { var l = new List<IntPtr>(); EnumChildWindows(p, (h, x) => { l.Add(h); return true; }, IntPtr.Zero); return l; }
  // A button's click, as its dialog gets it: WM_COMMAND with the button's id, BN_CLICKED.
  public static bool Press(IntPtr dialog, string label) {
    foreach (var c in Children(dialog)) {
      if (Kind(c) == "Button" && Text(c).Replace("&", "") == label) {
        return PostMessage(dialog, 0x0111, (IntPtr)GetDlgCtrlID(c), c);
      }
    }
    return false;
  }
  // The same answer as the button itself gets a mouse click: BM_CLICK, posted to the button.
  public static bool Click(IntPtr dialog, string label) {
    foreach (var c in Children(dialog)) {
      if (Kind(c) == "Button" && Text(c).Replace("&", "") == label) {
        return PostMessage(c, 0x00F5, IntPtr.Zero, IntPtr.Zero);
      }
    }
    return false;
  }
}
'@
function Shot([string]$name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save((Join-Path $Shots ($name + '.png')))
  $g.Dispose(); $bmp.Dispose()
}
# This user's own Root store (certutil -user reads it alone; .NET's view adds the machine's).
function Trusted {
  & "$env:SystemRoot\System32\certutil.exe" -user -store Root $Sha1 | Out-Null
  $LASTEXITCODE -eq 0
}
$before = @{}; foreach ($h in [Desk]::Windows()) { $before[[string]$h] = $true }
$startedAt = Get-Date
# Opened by Explorer, the way a double-click opens it (with Windows' checks of a marked file).
& "$env:SystemRoot\explorer.exe" $Target
'opened: ' + $Target
$seen = @{}; $shot = 0; $answered = @{}
$until = $startedAt.AddSeconds(120)
$marks = @(5, 20, 60)
while ((Get-Date) -lt $until) {
  $elapsed = ((Get-Date) - $startedAt).TotalSeconds
  if ($marks.Count -gt 0 -and $elapsed -ge $marks[0]) { Shot ('trust-run-at-' + $marks[0] + 's'); $marks = @($marks | Select-Object -Skip 1) }
  foreach ($h in [Desk]::Windows()) {
    $key = [string]$h
    if ($before.ContainsKey($key)) { continue }
    $title = [Desk]::Text($h); $kind = [Desk]::Kind($h)
    $program = (Get-Process -Id ([Desk]::Owner($h)) -ErrorAction SilentlyContinue).ProcessName
    $line = 'window: [' + $title + '] class=' + $kind + ' program=' + $program
    if (-not $seen.ContainsKey($line)) { $seen[$line] = $true; $line; $shot += 1; Shot ('trust-run-' + $shot) }
    $answer = if ($title -eq 'Security Warning') { 'Yes' } elseif ($title -like 'Open File*') { 'Run' } else { $null }
    if (-not $answer) { continue }
    if ($answered.ContainsKey($key)) {
      # Still showing: the last press was lost. Press again, by the other route each time.
      $last = $answered[$key]
      if (((Get-Date) - $last.At).TotalSeconds -ge 3) {
        $tries = $last.Tries + 1
        $sent = if ($tries % 2 -eq 0) { [Desk]::Press($h, $answer) } else { [Desk]::Click($h, $answer) }
        $answered[$key] = @{ At = (Get-Date); Tries = $tries }
        'pressed again: ' + $title + ' (' + $answer + ', try ' + ($tries + 1) + ', sent ' + $sent + ')'
      }
      continue
    }
    if ([Desk]::Press($h, $answer)) { 'asked: ' + $title; $answered[$key] = @{ At = (Get-Date); Tries = 0 } }
  }
  if (Trusted) { Start-Sleep -Seconds 3; $shot += 1; Shot ('trust-run-' + $shot); break }
  Start-Sleep -Milliseconds 500
}
'trusted: ' + (Trusted)
Shot 'trust-run-end'
# What started since the file was opened, for the report.
$since = Get-CimInstance Win32_Process | Where-Object { $_.CreationDate -ge $startedAt -and $_.ProcessId -ne $PID }
foreach ($p in $since) { 'process: ' + $p.Name + ' pid=' + $p.ProcessId + ' parent=' + $p.ParentProcessId + ' [' + $p.CommandLine + ']' }
# Only what this run started: the file's own window waiting at its pause, and its certutil.
$ours = @($since | Where-Object { $_.CommandLine -and ($_.CommandLine.Contains($Target) -or $_.CommandLine.Contains('rampart-root-')) } | ForEach-Object { $_.ProcessId })
foreach ($id in ($ours | Sort-Object -Unique)) {
  & "$env:SystemRoot\System32\taskkill.exe" /F /T /PID $id 2>&1 | Out-Null
}
if (Trusted) { 'done'; exit 0 } else { exit 1 }
`;
