import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Config, ConfigError, databaseUsesTls, loadConfig } from './config';
import { assertSafeStartup, StartupCheckError } from './security/startup';

const apiRoot = resolve(import.meta.dirname, '..');

function configError(env: Record<string, string>): ConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  return expect.unreachable(`expected loadConfig to throw ConfigError for ${JSON.stringify(env)}`);
}

describe('config', () => {
  it('validates env', () => {
    // Defaults apply.
    expect(loadConfig({})).toEqual({
      host: '127.0.0.1',
      port: 3001,
      databasePath: join(apiRoot, 'data', 'rampart.sqlite'),
      storagePath: join(apiRoot, 'data', 'files'),
      logLevel: 'info',
      hosted: false,
      installed: false,
      dataDir: null,
      serveWeb: false,
      webDistPath: resolve(apiRoot, '..', 'web', 'dist'),
      rateLimitMultiplier: 1,
      secretKeyHex: null,
      secretKeyPath: join(apiRoot, 'data', 'rampart-secret.key'),
      fipsMode: 'off',
      databaseUrl: null,
      s3: null,
    });

    // Port boundaries.
    expect(loadConfig({ API_PORT: '1' }).port).toBe(1);
    expect(loadConfig({ API_PORT: '65535' }).port).toBe(65535);
    for (const bad of ['0', '65536', 'abc']) {
      expect(configError({ API_PORT: bad }).keys).toEqual(['API_PORT']);
    }

    // One error names every bad key.
    const error = configError({
      API_PORT: 'abc',
      LOG_LEVEL: 'loud',
      DATABASE_PATH: '   ',
      STORAGE_PATH: ' ',
    });
    expect(error.keys).toEqual(['API_PORT', 'DATABASE_PATH', 'LOG_LEVEL', 'STORAGE_PATH']);
    for (const key of error.keys) expect(error.message).toContain(key);
    expect(error.name).toBe('ConfigError');
  });

  it('rejects ports that are not plain digits', () => {
    for (const bad of ['1.5', ' 3001', '3001 ', '+80', '-1', '0x10', '1e3', '3001abc']) {
      expect(configError({ API_PORT: bad }).keys, bad).toEqual(['API_PORT']);
    }
  });

  it('treats an empty value as unset', () => {
    const config = loadConfig({ API_PORT: '', DATABASE_PATH: '', LOG_LEVEL: '' });
    expect(config.port).toBe(3001);
    expect(config.logLevel).toBe('info');
    expect(config.databasePath).toBe(join(apiRoot, 'data', 'rampart.sqlite'));
  });

  it('resolves DATABASE_PATH against apps/api, not the working directory', () => {
    expect(loadConfig({ DATABASE_PATH: 'tmp/x.sqlite' }).databasePath).toBe(
      join(apiRoot, 'tmp', 'x.sqlite'),
    );
    const absolute = resolve(apiRoot, '..', 'elsewhere.sqlite');
    expect(isAbsolute(absolute)).toBe(true);
    expect(loadConfig({ DATABASE_PATH: absolute }).databasePath).toBe(absolute);
    expect(loadConfig({ DATABASE_PATH: ':memory:' }).databasePath).toBe(':memory:');
  });

  it('storage path', () => {
    // Defaults to apps/api/data/files, whatever the working directory.
    expect(loadConfig({}).storagePath).toBe(join(apiRoot, 'data', 'files'));
    // An empty value means the default.
    expect(loadConfig({ STORAGE_PATH: '' }).storagePath).toBe(join(apiRoot, 'data', 'files'));
    // A relative value resolves against apps/api, and may contain spaces.
    expect(loadConfig({ STORAGE_PATH: 'scratch/evidence files' }).storagePath).toBe(
      join(apiRoot, 'scratch', 'evidence files'),
    );
    expect(loadConfig({ STORAGE_PATH: '../outside' }).storagePath).toBe(
      resolve(apiRoot, '..', 'outside'),
    );
    // An absolute value is kept as given.
    const absolute = resolve(apiRoot, '..', 'evidence-store');
    expect(loadConfig({ STORAGE_PATH: absolute }).storagePath).toBe(absolute);
    // Whitespace only is refused, naming the key.
    for (const blank of [' ', '\t', ' \n ']) {
      const error = configError({ STORAGE_PATH: blank });
      expect(error.keys).toEqual(['STORAGE_PATH']);
      expect(error.message).toContain('STORAGE_PATH');
    }
  });

  it('accepts every pino level and nothing else', () => {
    for (const level of ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']) {
      expect(loadConfig({ LOG_LEVEL: level }).logLevel).toBe(level);
    }
    expect(configError({ LOG_LEVEL: 'INFO' }).keys).toEqual(['LOG_LEVEL']);
  });

  it('ignores unrelated env keys', () => {
    expect(loadConfig({ PATH: '/bin', WEB_PORT: 'nope' }).port).toBe(3001);
  });

  describe('hosted, serve-web, dist path and rate-limit multiplier', () => {
    it('defaults: local, no web serving, the web build next door, real limits', () => {
      const config = loadConfig({});
      expect(config.hosted).toBe(false);
      expect(config.serveWeb).toBe(false);
      expect(config.webDistPath).toBe(resolve(apiRoot, '..', 'web', 'dist'));
      expect(config.rateLimitMultiplier).toBe(1);
    });

    it('an empty value is unset', () => {
      const config = loadConfig({
        HOSTED: '',
        SERVE_WEB: '',
        WEB_DIST_PATH: '',
        RATE_LIMIT_MULTIPLIER: '',
      });
      expect(config.hosted).toBe(false);
      expect(config.serveWeb).toBe(false);
      expect(config.webDistPath).toBe(resolve(apiRoot, '..', 'web', 'dist'));
      expect(config.rateLimitMultiplier).toBe(1);
    });

    it('the booleans take exactly true or false', () => {
      expect(loadConfig({ HOSTED: 'true' }).hosted).toBe(true);
      expect(loadConfig({ HOSTED: 'false' }).hosted).toBe(false);
      expect(loadConfig({ SERVE_WEB: 'true' }).serveWeb).toBe(true);
      expect(loadConfig({ SERVE_WEB: 'false' }).serveWeb).toBe(false);
      for (const bad of ['TRUE', 'True', '1', '0', 'yes', 'no', ' true', 'true ', 'on']) {
        expect(configError({ HOSTED: bad }).keys, `HOSTED=${bad}`).toEqual(['HOSTED']);
        expect(configError({ SERVE_WEB: bad }).keys, `SERVE_WEB=${bad}`).toEqual(['SERVE_WEB']);
      }
    });

    it('the dist path resolves against apps/api; absolute is kept; blank is refused', () => {
      expect(loadConfig({ WEB_DIST_PATH: 'build/web' }).webDistPath).toBe(
        join(apiRoot, 'build', 'web'),
      );
      const absolute = resolve(apiRoot, '..', 'somewhere', 'dist');
      expect(loadConfig({ WEB_DIST_PATH: absolute }).webDistPath).toBe(absolute);
      for (const blank of [' ', '	']) {
        expect(configError({ WEB_DIST_PATH: blank }).keys).toEqual(['WEB_DIST_PATH']);
      }
    });

    it('the multiplier is digits only, from 1 to 1000', () => {
      expect(loadConfig({ RATE_LIMIT_MULTIPLIER: '1' }).rateLimitMultiplier).toBe(1);
      expect(loadConfig({ RATE_LIMIT_MULTIPLIER: '100' }).rateLimitMultiplier).toBe(100);
      expect(loadConfig({ RATE_LIMIT_MULTIPLIER: '1000' }).rateLimitMultiplier).toBe(1000);
      for (const bad of ['0', '1001', '1.5', '-1', '1e2', '+5', ' 5', '5 ', '0x10', 'abc']) {
        expect(configError({ RATE_LIMIT_MULTIPLIER: bad }).keys, bad).toEqual([
          'RATE_LIMIT_MULTIPLIER',
        ]);
      }
    });

    it('one error names every bad new key, with the old ones', () => {
      const error = configError({
        HOSTED: 'yes',
        SERVE_WEB: '1',
        WEB_DIST_PATH: ' ',
        RATE_LIMIT_MULTIPLIER: '0',
        API_PORT: 'abc',
      });
      expect(error.keys).toEqual([
        'API_PORT',
        'HOSTED',
        'RATE_LIMIT_MULTIPLIER',
        'SERVE_WEB',
        'WEB_DIST_PATH',
      ]);
      for (const key of error.keys) expect(error.message).toContain(key);
    });
  });

  describe('installed mode', () => {
    const windows = process.platform === 'win32';
    /** An absolute local folder on this OS. */
    const DATA_DIR = resolve(tmpdir(), 'rampart-installed-data');

    it('INSTALLED and RAMPART_DATA_DIR', () => {
      // Defaults: not installed, no data folder.
      expect(loadConfig({})).toMatchObject({ installed: false, dataDir: null });
      expect(loadConfig({ INSTALLED: '', RAMPART_DATA_DIR: '' })).toMatchObject({
        installed: false,
        dataDir: null,
      });
      // INSTALLED is exactly true or false.
      expect(loadConfig({ INSTALLED: 'true' }).installed).toBe(true);
      expect(loadConfig({ INSTALLED: 'false' }).installed).toBe(false);
      for (const bad of ['TRUE', 'True', '1', '0', 'yes', 'no', ' true', 'true ', 'on']) {
        const error = configError({ INSTALLED: bad });
        expect(error.keys, `INSTALLED=${bad}`).toEqual(['INSTALLED']);
        expect(error.message).toContain('INSTALLED must be true or false');
      }

      // An absolute local path is kept, normalized; it is read whatever INSTALLED says.
      expect(loadConfig({ RAMPART_DATA_DIR: DATA_DIR }).dataDir).toBe(DATA_DIR);
      expect(loadConfig({ RAMPART_DATA_DIR: `${DATA_DIR}${sep}` }).dataDir).toBe(DATA_DIR);
      expect(
        loadConfig({ RAMPART_DATA_DIR: join(DATA_DIR, 'x', '..'), INSTALLED: 'true' }).dataDir,
      ).toBe(DATA_DIR);
      if (windows) {
        expect(loadConfig({ RAMPART_DATA_DIR: 'C:\\ProgramData\\Rampart' }).dataDir).toBe(
          'C:\\ProgramData\\Rampart',
        );
        expect(loadConfig({ RAMPART_DATA_DIR: 'D:/Rampart Data' }).dataDir).toBe(
          'D:\\Rampart Data',
        );
      } else {
        expect(loadConfig({ RAMPART_DATA_DIR: '/var/lib/rampart' }).dataDir).toBe(
          '/var/lib/rampart',
        );
      }

      // Refused, naming the key and never the value: relative, network (UNC) and \\?\ paths, a
      // drive-relative or rootless one on Windows, blanks and control characters.
      const refused = [
        'hiddenfolder',
        './hiddenfolder',
        '..\\hiddenfolder',
        'C:hiddenfolder',
        '\\\\hiddenserver\\hiddenshare\\Rampart',
        '//hiddenserver/hiddenshare/Rampart',
        '\\\\?\\C:\\hiddenfolder',
        '//?/C:/hiddenfolder',
        '\\\\.\\C:\\hiddenfolder',
        '\\\\?\\UNC\\hiddenserver\\hiddenshare',
        ' ',
        ` ${join(DATA_DIR, 'hiddenfolder')}`,
        `${join(DATA_DIR, 'hiddenfolder')} `,
        `${DATA_DIR}\u0000hiddenfolder`,
        `${DATA_DIR}\nhiddenfolder`,
        ...(windows ? ['\\hiddenfolder', '/hiddenfolder'] : []),
      ];
      for (const value of refused) {
        const error = configError({ RAMPART_DATA_DIR: value });
        expect(error.keys, JSON.stringify(value)).toEqual(['RAMPART_DATA_DIR']);
        expect(error.message, JSON.stringify(value)).toContain('RAMPART_DATA_DIR');
        for (const part of ['hiddenfolder', 'hiddenserver', 'hiddenshare']) {
          expect(error.message, JSON.stringify(value)).not.toContain(part);
        }
      }
      // Each kind says what is wrong with it.
      expect(configError({ RAMPART_DATA_DIR: 'data' }).message).toContain(
        'RAMPART_DATA_DIR must be an absolute path',
      );
      expect(configError({ RAMPART_DATA_DIR: '\\\\server\\share' }).message).toContain(
        'RAMPART_DATA_DIR must be a folder on this computer, not a network (UNC) path',
      );
      expect(configError({ RAMPART_DATA_DIR: '\\\\?\\C:\\x' }).message).toContain(
        'RAMPART_DATA_DIR must not be a \\\\?\\ or \\\\.\\ path',
      );
    });

    it('installed mode fixes its paths under RAMPART_DATA_DIR', () => {
      const installed = loadConfig({ INSTALLED: 'true', RAMPART_DATA_DIR: DATA_DIR });
      expect(installed).toMatchObject({
        installed: true,
        dataDir: DATA_DIR,
        storagePath: join(DATA_DIR, 'files'),
        secretKeyPath: join(DATA_DIR, 'key', 'rampart-secret.key'),
      });
      // Empty means unset, so an installer's blank lines change nothing.
      expect(
        loadConfig({
          INSTALLED: 'true',
          RAMPART_DATA_DIR: DATA_DIR,
          STORAGE_PATH: '',
          SECRET_KEY_PATH: '',
          DATABASE_PATH: '',
        }),
      ).toEqual(installed);

      // Setting a path beside it is refused, naming each one, with every other bad key.
      const elsewhere = resolve(tmpdir(), 'elsewhere');
      for (const key of ['STORAGE_PATH', 'SECRET_KEY_PATH', 'DATABASE_PATH']) {
        const error = configError({
          INSTALLED: 'true',
          RAMPART_DATA_DIR: DATA_DIR,
          [key]: elsewhere,
        });
        expect(error.keys, key).toEqual([key]);
        expect(error.message).toBe(
          `Invalid configuration: ${key} is set by RAMPART_DATA_DIR in installed mode`,
        );
      }
      const all = configError({
        INSTALLED: 'true',
        STORAGE_PATH: 'files',
        SECRET_KEY_PATH: elsewhere,
        DATABASE_PATH: ':memory:',
        API_PORT: 'abc',
      });
      expect(all.keys).toEqual(['API_PORT', 'DATABASE_PATH', 'SECRET_KEY_PATH', 'STORAGE_PATH']);
      for (const key of ['DATABASE_PATH', 'SECRET_KEY_PATH', 'STORAGE_PATH']) {
        expect(all.message).toContain(`${key} is set by RAMPART_DATA_DIR in installed mode`);
      }
      // A bad data folder is named with them.
      expect(
        configError({ INSTALLED: 'true', RAMPART_DATA_DIR: 'relative', STORAGE_PATH: 'files' })
          .keys,
      ).toEqual(['RAMPART_DATA_DIR', 'STORAGE_PATH']);

      // Outside installed mode the paths are the operator's, even with a data folder set (the
      // startup rule data-dir-needs-installed refuses that start).
      const local = loadConfig({ RAMPART_DATA_DIR: DATA_DIR, STORAGE_PATH: elsewhere });
      expect(local.installed).toBe(false);
      expect(local.storagePath).toBe(elsewhere);
      expect(local.secretKeyPath).toBe(join(apiRoot, 'data', 'rampart-secret.key'));
      expect(loadConfig({ INSTALLED: 'false', STORAGE_PATH: elsewhere }).storagePath).toBe(
        elsewhere,
      );
    });
  });

  describe('secret key settings', () => {
    const KEY = '0123456789abcdef'.repeat(4);

    it('a 64-hex key in either case parses to lowercase', () => {
      expect(loadConfig({ RAMPART_SECRET_KEY: KEY }).secretKeyHex).toBe(KEY);
      expect(loadConfig({ RAMPART_SECRET_KEY: KEY.toUpperCase() }).secretKeyHex).toBe(KEY);
      const mixed = 'AbCdEf0123456789'.repeat(4);
      expect(loadConfig({ RAMPART_SECRET_KEY: mixed }).secretKeyHex).toBe(mixed.toLowerCase());
    });

    it('unset or empty is null', () => {
      expect(loadConfig({}).secretKeyHex).toBeNull();
      expect(loadConfig({ RAMPART_SECRET_KEY: '' }).secretKeyHex).toBeNull();
    });

    it('refuses a wrong length, a non-hex character or one byte repeated, naming the key only', () => {
      const bad = [
        KEY.slice(0, 63),
        `${KEY}0`,
        `${KEY.slice(0, 63)}g`,
        '0'.repeat(64),
        'ab'.repeat(32),
        'FF'.repeat(32),
        ` ${KEY}`,
        `${KEY}
`,
      ];
      for (const value of bad) {
        const error = configError({ RAMPART_SECRET_KEY: value });
        expect(error.keys, JSON.stringify(value)).toEqual(['RAMPART_SECRET_KEY']);
        expect(error.message).toContain('RAMPART_SECRET_KEY');
        // The value itself never reaches the message, even a near-miss key.
        expect(error.message).not.toContain(value.trim().slice(0, 32));
      }
    });

    it('SECRET_KEY_PATH resolves against apps/api; absolute is kept; blank is refused', () => {
      expect(loadConfig({}).secretKeyPath).toBe(join(apiRoot, 'data', 'rampart-secret.key'));
      expect(loadConfig({ SECRET_KEY_PATH: '' }).secretKeyPath).toBe(
        join(apiRoot, 'data', 'rampart-secret.key'),
      );
      expect(loadConfig({ SECRET_KEY_PATH: 'scratch/k.key' }).secretKeyPath).toBe(
        join(apiRoot, 'scratch', 'k.key'),
      );
      const absolute = resolve(apiRoot, '..', 'keys', 'r.key');
      expect(loadConfig({ SECRET_KEY_PATH: absolute }).secretKeyPath).toBe(absolute);
      for (const blank of [' ', '	']) {
        expect(configError({ SECRET_KEY_PATH: blank }).keys).toEqual(['SECRET_KEY_PATH']);
      }
    });
  });

  describe('FIPS_MODE', () => {
    it('unset and empty give off; off and required parse', () => {
      expect(loadConfig({}).fipsMode).toBe('off');
      expect(loadConfig({ FIPS_MODE: '' }).fipsMode).toBe('off');
      expect(loadConfig({ FIPS_MODE: 'off' }).fipsMode).toBe('off');
      expect(loadConfig({ FIPS_MODE: 'required' }).fipsMode).toBe('required');
    });

    it('on, REQUIRED, true and " required" are refused and named', () => {
      for (const bad of ['on', 'REQUIRED', 'true', ' required', 'required ', 'Off', '1']) {
        const error = configError({ FIPS_MODE: bad });
        expect(error.keys, JSON.stringify(bad)).toEqual(['FIPS_MODE']);
        expect(error.message).toContain('FIPS_MODE');
      }
      // Named alongside the other bad keys, sorted.
      expect(configError({ FIPS_MODE: 'on', API_PORT: 'x' }).keys).toEqual([
        'API_PORT',
        'FIPS_MODE',
      ]);
    });
  });

  it('DATABASE_URL', () => {
    const DB = 'postgres://rampart@db.internal:5432/rampart';
    // Unset and empty give null.
    expect(loadConfig({}).databaseUrl).toBeNull();
    expect(loadConfig({ DATABASE_URL: '' }).databaseUrl).toBeNull();

    // postgres:// and postgresql:// parse, with no sslmode or any of the six.
    expect(loadConfig({ DATABASE_URL: DB }).databaseUrl).toBe(DB);
    const plain = 'postgresql://rampart@db.internal/rampart';
    expect(loadConfig({ DATABASE_URL: plain }).databaseUrl).toBe(plain);
    for (const mode of ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full']) {
      for (const scheme of ['postgres', 'postgresql']) {
        const url = `${scheme}://rampart@db.internal:5432/rampart?sslmode=${mode}`;
        expect(loadConfig({ DATABASE_URL: url }).databaseUrl, url).toBe(url);
      }
    }
    // application_name is kept as given; any other parameter is refused (the next test).
    const withOther = `${DB}?application_name=x&sslmode=require`;
    expect(loadConfig({ DATABASE_URL: withOther }).databaseUrl).toBe(withOther);
    // SQLite keeps its default path.
    expect(loadConfig({ DATABASE_URL: DB }).databasePath).toBe(
      join(apiRoot, 'data', 'rampart.sqlite'),
    );

    // A wrong scheme, no host, no database, extra segments and a bad sslmode are refused. So
    // are a URL without a user (postgres.js would take PGUSER), more than one host, a host
    // postgres.js would decode into a socket path, and port 0 (postgres.js would use PGPORT).
    const bad = [
      'http://db.internal/rampart',
      'mysql://db.internal/rampart',
      'postgres:///rampart',
      'postgresql://db.internal/rampart',
      'postgres://@db.internal/rampart',
      'postgres://rampart@db.one,db.two/rampart',
      'postgres://rampart@%2Ftmp/rampart',
      'postgres://rampart@db.internal:0/rampart',
      'postgres://db.internal',
      'postgres://db.internal/',
      'postgres://db.internal/rampart/extra',
      'postgres://db.internal/rampart/',
      'postgres://db.internal//rampart',
      `${DB}?sslmode=REQUIRE`,
      `${DB}?sslmode=on`,
      `${DB}?sslmode=`,
      `${DB}?sslmode=require&sslmode=disable`,
      `${DB} `,
      ` ${DB}`,
      '   ',
      'not a url',
    ];
    for (const value of bad) {
      const error = configError({ DATABASE_URL: value });
      expect(error.keys, JSON.stringify(value)).toEqual(['DATABASE_URL']);
      expect(error.message).toContain('DATABASE_URL');
    }
    // Named alongside the other bad keys, sorted.
    expect(configError({ DATABASE_URL: 'http://x/y', API_PORT: 'x' }).keys).toEqual([
      'API_PORT',
      'DATABASE_URL',
    ]);
  });

  it('DATABASE_URL carries no parameter but sslmode', () => {
    // postgres.js 4.1.1 reads its own settings from a URL's query: host and port replace the
    // URL's, database and user override it, ssl turns TLS on, options and any unknown name
    // become server settings (search_path among them), and sslrootcert reads a file. Each is
    // refused, named, and its value never shown: it could be anything pasted there.
    const DB = 'postgres://rampart@db.internal:5432/rampart';
    const refused: [name: string, value: string][] = [
      ['host', 'u1-host.example'],
      ['hostaddr', '192.0.2.71'],
      ['port', '7071'],
      ['database', 'u1_database'],
      ['dbname', 'u1_dbname'],
      ['db', 'u1_db'],
      ['user', 'u1_user'],
      ['username', 'u1_username'],
      // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — made up, never a password
      ['password', 'u1-password-value'], // gitleaks:allow
      ['ssl', 'u1-ssl'],
      ['options', '-c search_path=u1_options'],
      ['search_path', 'u1_search_path'],
      ['sslrootcert', 'u1-root.pem'],
      ['sslcert', 'u1-cert.pem'],
      ['sslkey', 'u1-key.pem'],
      ['sslnegotiation', 'u1-direct'],
      ['target_session_attrs', 'u1-read-only'],
      ['connect_timeout', '7072'],
      ['SSLMODE', 'u1-upper'],
      ['u1unknown', 'u1-unknown-value'],
    ];
    for (const [name, value] of refused) {
      const query = `${name}=${encodeURIComponent(value)}`;
      for (const url of [`${DB}?${query}`, `${DB}?sslmode=require&${query}`]) {
        const error = configError({ DATABASE_URL: url });
        expect(error.keys, url).toEqual(['DATABASE_URL']);
        expect(error.message, url).toContain(`DATABASE_URL must not carry the parameter ${name} (`);
        expect(error.message, url).not.toContain(value);
        expect(error.message, url).not.toContain(encodeURIComponent(value));
      }
    }
    // Several at once are all named, once each, in the order given.
    expect(configError({ DATABASE_URL: `${DB}?host=a&port=1&host=b` }).message).toContain(
      'DATABASE_URL must not carry the parameters host, port (',
    );
    // A name that isn't a plain name could be part of a password typed into the wrong place:
    // refused without being shown.
    for (const name of ['u1%2Fpart', 'u1%40part', 'u1%3Apart', 'u1%20part', '', 'u1'.repeat(40)]) {
      const url = `${DB}?${name}=u1-odd-value`;
      const error = configError({ DATABASE_URL: url });
      expect(error.keys, url).toEqual(['DATABASE_URL']);
      expect(error.message, url).toContain(
        'DATABASE_URL must not carry a parameter other than sslmode',
      );
      expect(error.message, url).not.toContain('u1');
    }

    // One sslmode still loads, each of the six, alone or with the two kept parameters.
    for (const mode of ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full']) {
      const url = `${DB}?sslmode=${mode}`;
      expect(loadConfig({ DATABASE_URL: url }).databaseUrl, url).toBe(url);
    }
    // channel_binding, which postgres.js 4.1.1 honours (require refuses a login it can't bind
    // to the server's certificate, as Neon's URLs ask), and application_name, a label, are kept.
    for (const binding of ['disable', 'prefer', 'require']) {
      const url = `${DB}?sslmode=require&channel_binding=${binding}`;
      expect(loadConfig({ DATABASE_URL: url }).databaseUrl, url).toBe(url);
    }
    const labelled = `${DB}?application_name=rampart-worker&sslmode=verify-full`;
    expect(loadConfig({ DATABASE_URL: labelled }).databaseUrl).toBe(labelled);
    // Each at most once and with a value it can mean; the messages name the parameter only.
    const misused: [query: string, message: string][] = [
      ['channel_binding=u1-bind', 'channel_binding must be one of disable, prefer, require'],
      ['channel_binding=', 'channel_binding must be one of disable, prefer, require'],
      ['channel_binding=require&channel_binding=require', 'must give channel_binding at most once'],
      ['application_name=a&application_name=b', 'must give application_name at most once'],
      ['application_name=u1%00label', 'application_name must not hold a control character'],
      ['application_name=u1%0Alabel', 'application_name must not hold a control character'],
    ];
    for (const [query, message] of misused) {
      const error = configError({ DATABASE_URL: `${DB}?${query}` });
      expect(error.keys, query).toEqual(['DATABASE_URL']);
      expect(error.message, query).toContain(`DATABASE_URL ${message}`);
      expect(error.message, query).not.toContain('u1');
    }
  });

  it('databaseUsesTls', () => {
    const at = (query: string) => `postgres://rampart@db.internal/rampart${query}`;
    for (const mode of ['require', 'verify-ca', 'verify-full']) {
      expect(databaseUsesTls(at(`?sslmode=${mode}`)), mode).toBe(true);
    }
    for (const mode of ['disable', 'allow', 'prefer']) {
      expect(databaseUsesTls(at(`?sslmode=${mode}`)), mode).toBe(false);
    }
    expect(databaseUsesTls(at(''))).toBe(false);
    expect(databaseUsesTls(at('?application_name=require'))).toBe(false);
    expect(databaseUsesTls(at('?sslmode=REQUIRE'))).toBe(false);
    expect(databaseUsesTls('not a url')).toBe(false);
  });

  describe('S3 settings', () => {
    const S3 = {
      S3_ENDPOINT: 'https://objects.example.test/',
      S3_BUCKET: 'rampart-files',
      S3_ACCESS_KEY_ID: 'AKEXAMPLEKEY',
      // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up test value, not a secret
      S3_SECRET_ACCESS_KEY: 'test-only-s3-secret-value', // gitleaks:allow
    };
    const FOUR = Object.keys(S3);

    it('S3 settings are all or none', () => {
      expect(loadConfig({}).s3).toBeNull();
      expect(loadConfig({ S3_ENDPOINT: '', S3_BUCKET: '', S3_REGION: '' }).s3).toBeNull();
      expect(loadConfig(S3).s3).toEqual({
        endpoint: 'https://objects.example.test',
        bucket: 'rampart-files',
        accessKeyId: 'AKEXAMPLEKEY',
        secretAccessKey: S3.S3_SECRET_ACCESS_KEY,
        region: 'auto',
      });
      expect(loadConfig({ ...S3, S3_REGION: '' }).s3?.region).toBe('auto');
      expect(loadConfig({ ...S3, S3_REGION: 'us-east-1' }).s3?.region).toBe('us-east-1');
      expect(loadConfig({ ...S3, S3_ENDPOINT: 'http://127.0.0.1:9000' }).s3?.endpoint).toBe(
        'http://127.0.0.1:9000',
      );

      // Every one-to-three subset of the four names each missing key, and only those.
      for (let mask = 1; mask < 15; mask += 1) {
        const set = FOUR.filter((_, index) => (mask & (1 << index)) !== 0);
        const env = Object.fromEntries(set.map((key) => [key, S3[key as keyof typeof S3]]));
        const missing = FOUR.filter((key) => !set.includes(key)).sort();
        const error = configError(env);
        expect(error.keys, JSON.stringify(set)).toEqual(missing);
        for (const key of missing) expect(error.message).toContain(key);
        expect(error.message).toContain('must be set with the other S3_ settings');
      }
      // An empty value counts as missing.
      expect(configError({ ...S3, S3_BUCKET: '' }).keys).toEqual(['S3_BUCKET']);

      // S3_REGION alone is refused, naming the four it needs.
      const alone = configError({ S3_REGION: 'us-east-1' });
      expect(alone.keys).toEqual([...FOUR].sort());
      expect(alone.message).toContain('must be set with the other S3_ settings');
    });

    it('S3 value edges', () => {
      const refused: [string, string][] = [
        ['S3_ENDPOINT', 'ftp://objects.example.test'],
        ['S3_ENDPOINT', 'https://user:pw@objects.example.test'],
        ['S3_ENDPOINT', 'https://user@objects.example.test'],
        ['S3_ENDPOINT', 'https://objects.example.test/?x=1'],
        ['S3_ENDPOINT', 'https://objects.example.test/#top'],
        ['S3_ENDPOINT', 'https://objects.example.test/path'],
        ['S3_ENDPOINT', 'https://objects.example.test//'],
        ['S3_ENDPOINT', ' https://objects.example.test'],
        ['S3_ENDPOINT', 'objects.example.test'],
        ['S3_BUCKET', 'ab'],
        ['S3_BUCKET', 'a..b'],
        ['S3_BUCKET', '192.168.0.1'],
        ['S3_BUCKET', 'Upper'],
        ['S3_BUCKET', 'a'.repeat(64)],
        ['S3_BUCKET', '-abc'],
        ['S3_BUCKET', 'abc-'],
        ['S3_BUCKET', 'ab_c'],
        ['S3_ACCESS_KEY_ID', 'AK EXAMPLE'],
        ['S3_ACCESS_KEY_ID', 'A'.repeat(129)],
        ['S3_SECRET_ACCESS_KEY', 'x'.repeat(7)],
        ['S3_SECRET_ACCESS_KEY', 'x'.repeat(257)],
        ['S3_SECRET_ACCESS_KEY', 'abcd efgh'],
        ['S3_SECRET_ACCESS_KEY', 'abcdefgh\t'],
        ['S3_REGION', 'US'],
        ['S3_REGION', 'us_east_1'],
        ['S3_REGION', 'a'.repeat(33)],
      ];
      for (const [key, value] of refused) {
        const error = configError({ ...S3, [key]: value });
        expect(error.keys, `${key}=${JSON.stringify(value)}`).toEqual([key]);
        expect(error.message).toContain(key);
      }

      type S3Field = keyof NonNullable<Config['s3']>;
      const kept: [string, string, S3Field][] = [
        ['S3_BUCKET', 'abc', 'bucket'],
        ['S3_BUCKET', `a${'b'.repeat(61)}c`, 'bucket'],
        ['S3_BUCKET', 'my.bucket-1', 'bucket'],
        ['S3_BUCKET', '192.168.0.1a', 'bucket'],
        ['S3_ACCESS_KEY_ID', 'A', 'accessKeyId'],
        ['S3_ACCESS_KEY_ID', 'A'.repeat(128), 'accessKeyId'],
        ['S3_SECRET_ACCESS_KEY', 'x'.repeat(8), 'secretAccessKey'],
        ['S3_SECRET_ACCESS_KEY', 'x'.repeat(256), 'secretAccessKey'],
        ['S3_REGION', 'a'.repeat(32), 'region'],
        ['S3_REGION', 'auto', 'region'],
      ];
      for (const [key, value, field] of kept) {
        expect(loadConfig({ ...S3, [key]: value }).s3?.[field], `${key}=${value}`).toBe(value);
      }
      expect(
        loadConfig({ ...S3, S3_ENDPOINT: 'https://objects.example.test:9443' }).s3?.endpoint,
      ).toBe('https://objects.example.test:9443');
    });

    it('never echoes a credential', () => {
      // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up test value, not a secret
      const password = 'pgTestOnlyPw7731'; // gitleaks:allow
      const noTls = `postgres://rampart:${password}@db.internal:5432/rampart`;
      const messages: string[] = [];
      const collect = (run: () => unknown) => {
        try {
          run();
        } catch (error) {
          if (error instanceof ConfigError || error instanceof StartupCheckError) {
            messages.push(error.message);
            return;
          }
          throw error;
        }
        throw new Error('expected a refusal');
      };

      // Bad DATABASE_URL values that carry the password.
      for (const value of [
        `http://rampart:${password}@db.internal/rampart`,
        `postgres://rampart:${password}@db.internal/rampart/extra`,
        `${noTls}?sslmode=on`,
        `postgres://rampart:${password}@/rampart`,
      ]) {
        collect(() => loadConfig({ DATABASE_URL: value }));
      }
      // Bad S3 values, and a partial set that carries the secret.
      collect(() => loadConfig({ ...S3, S3_SECRET_ACCESS_KEY: `${password} x` }));
      collect(() => loadConfig({ S3_SECRET_ACCESS_KEY: S3.S3_SECRET_ACCESS_KEY }));
      collect(() =>
        loadConfig({ ...S3, S3_ENDPOINT: `https://k:${password}@objects.example.test` }),
      );
      // Hosted startup refusals with both set.
      const hosted = {
        HOSTED: 'true',
        SERVE_WEB: 'true',
        RAMPART_SECRET_KEY: '0123456789abcdef'.repeat(4),
      };
      const s3Http = { ...S3, S3_ENDPOINT: 'http://objects.example.test' };
      collect(() => {
        assertSafeStartup(loadConfig({ ...hosted, ...s3Http, DATABASE_URL: noTls }));
      });
      collect(() => {
        assertSafeStartup(loadConfig({ ...hosted, DATABASE_URL: noTls }));
      });

      expect(messages).toHaveLength(9);
      for (const message of messages) {
        expect(message).not.toContain(password);
        expect(message).not.toContain(S3.S3_SECRET_ACCESS_KEY);
        expect(message).not.toContain('db.internal');
      }
    });
  });
});
