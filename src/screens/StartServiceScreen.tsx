import React, { useState, useRef, useEffect } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { spawn, ChildProcess } from 'child_process';
import { NupoConfig, OdooServiceConfig, getPrimaryColor, getSecondaryColor, getTextColor, getCursorColor, CliStartArgs } from '../types/index.js';
import { buildAddonsPaths, buildLaunchCmd, discoverServices, LaunchOpts, resolveAutoUpdateModules, mergeModuleLists, resolveFreeHttpPort, httpPortForBranch, MAX_AUTO_HTTP_PORT } from '../services/odoo.js';
import { findDefaultDatabase } from '../services/database.js';
import { LeftPanel } from '../components/LeftPanel.js';
import { useTerminalSize } from '../hooks/useTerminalSize.js';
import { copyToClipboard, checkPortAvailability } from '../services/system.js';

interface StartServiceScreenProps {
  config: NupoConfig;
  leftWidth: number;
  onBack: () => void;
  onServiceRunning: (service: OdooServiceConfig) => void;
  onServiceStopped: () => void;
  autoStart?: CliStartArgs;
  initialService?: OdooServiceConfig;
}

type Step = 'select' | 'args_list' | 'input_db' | 'input_port' | 'input_module' | 'input_install' | 'select_dev' | 'running';

const ARGS_ITEMS = [
  { key: 'shell'           as const, label: 'shell',             type: 'toggle' as const },
  { key: 'db'              as const, label: '-d <database>',     type: 'input'  as const },
  { key: 'port'            as const, label: '-p <port>',         type: 'input'  as const },
  { key: 'module'          as const, label: '-u <module>',       type: 'input'  as const },
  { key: 'auto_update'     as const, label: '--auto-update',     type: 'toggle' as const },
  { key: 'install'         as const, label: '-i <module>',       type: 'input'  as const },
  { key: 'stop_after_init' as const, label: '--stop-after-init', type: 'toggle' as const },
  { key: 'no_http'         as const, label: '--no-http',         type: 'toggle' as const },
  { key: 'dev'             as const, label: '--dev',             type: 'submenu' as const },
  { key: 'launch'          as const, label: 'Lancer →',          type: 'action' as const },
];

const DEV_OPTIONS: { key: string; label: string; description: string }[] = [
  { key: 'all',      label: 'all',      description: 'alias pour xml, reload, qweb, access' },
  { key: 'xml',      label: 'xml',      description: 'lire les templates QWeb depuis les fichiers XML' },
  { key: 'reload',   label: 'reload',   description: 'redémarrer si un fichier Python est modifié' },
  { key: 'qweb',     label: 'qweb',     description: 'breakpoint dans l\'évaluation QWeb (t-debug)' },
  { key: 'werkzeug', label: 'werkzeug', description: 'afficher la trace complète en cas d\'exception' },
  { key: 'replica',  label: 'replica',  description: 'simuler --db_replica_host sur le même serveur' },
  { key: 'access',   label: 'access',   description: 'logger la trace sur les erreurs 403 (AccessError)' },
];

// ── Helpers ──────────────────────────────────────────────────────────────────


const LEVEL_COLORS: Record<string, string> = {
  INFO:     'green',
  WARNING:  'yellow',
  ERROR:    'red',
  CRITICAL: 'red',
  DEBUG:    'gray',
};

function LogLine({ line, idx }: { line: string; idx: number }): React.ReactElement {
  const match = line.match(/\b(INFO|WARNING|ERROR|CRITICAL|DEBUG)\b/);
  if (!match || match.index === undefined) {
    return <Text key={idx} color="white" wrap="wrap">{line}</Text>;
  }
  const level  = match[0]!;
  const before = line.slice(0, match.index);
  const after  = line.slice(match.index + level.length);
  return (
    <Text key={idx} color="white" wrap="wrap">
      {before}<Text color={LEVEL_COLORS[level]}>{level}</Text>{after}
    </Text>
  );
}

// ── Component ────────────────────────────────────────────────────────────────

export function StartServiceScreen({
  config,
  leftWidth,
  onBack,
  onServiceRunning,
  onServiceStopped,
  autoStart,
  initialService,
}: StartServiceScreenProps) {
  const { rows } = useTerminalSize();
  // Only used by the 'select' fallback step below, unreachable while nupo
  // always provides initialService — kept for type-safety / robustness.
  const [services, setServices] = useState<OdooServiceConfig[]>(initialService ? [initialService] : []);
  useEffect(() => {
    if (initialService) return;
    void discoverServices(config).then(setServices);
  }, [config, initialService]);
  const textColor = getTextColor(config);
  const cursorColor = getCursorColor(config);

  const [step,       setStep]       = useState<Step>(initialService ? 'args_list' : 'select');
  const [selected,   setSelected]   = useState(0);
  const [argsCursor, setArgsCursor] = useState(0);
  const [devCursor,  setDevCursor]  = useState(0);

  const [useShell,      setUseShell]      = useState(false);
  const [dbName,        setDbName]        = useState('');
  const [moduleName,    setModuleName]    = useState('');
  const [autoUpdate,    setAutoUpdate]    = useState(false);
  const [installName,   setInstallName]   = useState('');
  const [stopAfterInit, setStopAfterInit] = useState(false);
  const [noHttp,        setNoHttp]        = useState(false);
  const [devFeatures,   setDevFeatures]   = useState<string[]>([]);
  const [inputValue,    setInputValue]    = useState('');
  const [httpPort,      setHttpPort]      = useState<number | null>(null);
  const [portError,     setPortError]     = useState<string | null>(null);
  const [portChecking,  setPortChecking]  = useState(false);

  const [logs,         setLogs]         = useState<string[]>([]);
  const [exitCode,     setExitCode]     = useState<number | null>(null);
  const [scrollOffset, setScrollOffset] = useState(0);
  const [filterText,   setFilterText]   = useState('');
  const [filterMode,   setFilterMode]   = useState(false);
  const [autoStartError, setAutoStartError] = useState<string | null>(null);
  const [copyMode,     setCopyMode]     = useState(false);
  const [copyInput,    setCopyInput]    = useState('');
  const [copyResult,   setCopyResult]   = useState<'ok' | 'failed' | null>(null);

  const childRef         = useRef<ChildProcess | null>(null);
  const mountedRef       = useRef(true);
  const activeServiceRef = useRef<OdooServiceConfig | null>(null);
  const activePortRef    = useRef<number | null>(null);
  const userStoppedRef   = useRef(false);
  const maxScrollRef     = useRef(0);

  useEffect(() => {
    if (!copyResult) return;
    const t = setTimeout(() => setCopyResult(null), 2000);
    return () => clearTimeout(t);
  }, [copyResult]);

  useEffect(() => {
    return () => {
      mountedRef.current = false;
      childRef.current?.kill('SIGTERM');
    };
  }, []);

  const service  = initialService ?? services[selected] as OdooServiceConfig | undefined;

  useEffect(() => {
    if (!service) return;
    void findDefaultDatabase(service.name).then(db => {
      if (db && mountedRef.current) setDbName(prev => prev || db);
    });
  }, [service?.name]); // eslint-disable-line react-hooks/exhaustive-deps
  const warnNoDb = !!(moduleName || installName || autoUpdate) && !dbName;

  // Fixed rows consumed outside the log box:
  // App borders(2) + Header(2) + running view padY(2) + gaps(4)
  // + header row(1) + urls box(4) + filter box(3) + controls(1) + log borders(2) = 21
  const logBoxHeight = Math.max(5, rows - 19); // outer height incl. borders
  const visibleLines = Math.max(3, logBoxHeight - 2); // inner content lines

  // ── Launch ────────────────────────────────────────────────────────────────

  const launchService = (
    svc?: OdooServiceConfig,
    overrideOpts?: LaunchOpts,
    initialLogs: string[] = [],
  ) => {
    const target = svc ?? service;
    if (!target) return;
    const opts = overrideOpts ?? { shell: useShell, db: dbName, module: moduleName, install: installName, stopAfterInit, noHttp, devFeatures, httpPort: httpPort ?? undefined };

    activeServiceRef.current = target;
    activePortRef.current = opts.httpPort ?? null;
    setLogs(initialLogs);
    setExitCode(null);
    setScrollOffset(0);
    setStep('running');
    onServiceRunning(target);

    const { cmd, args } = buildLaunchCmd(target, opts);

    const proc = spawn(cmd, args);
    childRef.current = proc;

    const appendChunk = (chunk: Buffer) => {
      if (!mountedRef.current) return;
      const lines = chunk.toString().split('\n').filter(l => l.length > 0);
      setLogs(prev => [...prev, ...lines].slice(-(config.log_buffer_size ?? 500)));
    };

    proc.stdout?.on('data', appendChunk);
    proc.stderr?.on('data', appendChunk);
    proc.on('close', code => {
      childRef.current = null;
      if (!mountedRef.current) return;
      if (userStoppedRef.current) {
        userStoppedRef.current = false;
        setLogs([]);
        setExitCode(null);
        setScrollOffset(0);
        setStep('args_list');
      } else {
        setExitCode(code ?? -1);
      }
      onServiceStopped();
    });
  };

  const prepareAndLaunch = async () => {
    if (!service) return;
    const info: string[] = [];

    let module = moduleName;
    if (autoUpdate && dbName) {
      const result = await resolveAutoUpdateModules(service, dbName);
      module = mergeModuleLists(moduleName, result.modules);
      info.push(!result.ok
        ? `[nupo] auto-update skipped: ${result.error ?? 'unknown error'}`
        : result.modules.length > 0
          ? `[nupo] auto-update: ${result.modules.join(',')}`
          : '[nupo] auto-update: all modules up to date');
    }

    let port = httpPort ?? undefined;
    if (port === undefined && !useShell && !noHttp) {
      port = (await resolveFreeHttpPort(service)) ?? undefined;
      if (port === undefined) info.push(`[nupo] no free HTTP port found up to ${MAX_AUTO_HTTP_PORT}, using the .conf port`);
    }

    if (!mountedRef.current) return;
    launchService(service, { shell: useShell, db: dbName, module, install: installName, stopAfterInit, noHttp, devFeatures, httpPort: port }, info);
  };

  // ── Auto-start from CLI ────────────────────────────────────────────────────

  useEffect(() => {
    if (!autoStart) return;
    if (!initialService) {
      setAutoStartError(`Service introuvable : "${autoStart.serviceName}"`);
      return;
    }
    launchService(initialService, {
      shell:         autoStart.shell,
      db:            autoStart.db            ?? '',
      module:        autoStart.module        ?? '',
      install:       autoStart.install       ?? '',
      stopAfterInit: autoStart.stopAfterInit,
      noHttp:        false,
      devFeatures:   [],
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Input hooks ───────────────────────────────────────────────────────────

  useInput((_char, key) => {
    if (key.escape) { onBack(); return; }
    if (autoStartError) return;
    if (services.length === 0) return;
    if (key.upArrow)   setSelected(p => Math.max(0, p - 1));
    if (key.downArrow) setSelected(p => Math.min(services.length - 1, p + 1));
    if (key.return && service) setStep('args_list');
  }, { isActive: step === 'select' });

  useInput((char, key) => {
    if (key.escape) { if (initialService) { onBack(); } else { setStep('select'); } return; }
    if (key.upArrow)   setArgsCursor(p => Math.max(0, p - 1));
    if (key.downArrow) setArgsCursor(p => Math.min(ARGS_ITEMS.length - 1, p + 1));
    if (key.return || char === ' ') {
      const item = ARGS_ITEMS[argsCursor]!;
      switch (item.key) {
        case 'shell':           setUseShell(p => !p); break;
        case 'stop_after_init': setStopAfterInit(p => !p); break;
        case 'no_http':         setNoHttp(p => !p); break;
        case 'auto_update':     setAutoUpdate(p => !p); break;
        case 'db':      setInputValue(dbName);      setStep('input_db');      break;
        case 'port':
          setInputValue(httpPort !== null ? String(httpPort) : '');
          setPortError(null);
          setStep('input_port');
          break;
        case 'module':  setInputValue(moduleName);  setStep('input_module');  break;
        case 'install': setInputValue(installName); setStep('input_install'); break;
        case 'dev':     setDevCursor(0);            setStep('select_dev');    break;
        case 'launch':  void prepareAndLaunch(); break;
      }
    }
  }, { isActive: step === 'args_list' });

  useInput((_char, key) => {
    if (key.escape) setStep('args_list');
  }, { isActive: step === 'input_db' });

  useInput((_char, key) => {
    if (key.escape && !portChecking) setStep('args_list');
  }, { isActive: step === 'input_port' });

  const handlePortSubmit = (value: string) => {
    if (portChecking) return;
    const raw = value.trim();
    if (!raw) { setHttpPort(null); setStep('args_list'); return; }
    const port = Number(raw);
    if (!/^\d+$/.test(raw) || port < 1 || port > 65535) {
      setPortError('Port invalide : entrez un nombre entre 1 et 65535.');
      return;
    }
    setPortChecking(true);
    void checkPortAvailability(port).then(status => {
      if (!mountedRef.current) return;
      setPortChecking(false);
      if (status === 'available') { setHttpPort(port); setStep('args_list'); return; }
      setPortError(
        status === 'in_use'            ? `Le port ${port} est déjà utilisé.` :
        status === 'permission_denied' ? `Le port ${port} nécessite les droits root (ports < 1024).` :
                                         `Impossible de vérifier le port ${port}.`,
      );
    });
  };

  useInput((_char, key) => {
    if (key.escape) setStep('args_list');
  }, { isActive: step === 'input_module' });

  useInput((_char, key) => {
    if (key.escape) setStep('args_list');
  }, { isActive: step === 'input_install' });

  useInput((char, key) => {
    if (key.escape) { setStep('args_list'); return; }
    if (key.upArrow)   setDevCursor(p => Math.max(0, p - 1));
    if (key.downArrow) setDevCursor(p => Math.min(DEV_OPTIONS.length - 1, p + 1));
    if (key.return || char === ' ') {
      const opt = DEV_OPTIONS[devCursor]!;
      setDevFeatures(prev => {
        if (opt.key === 'all') {
          // toggling 'all' clears individual selections
          return prev.includes('all') ? [] : ['all'];
        }
        // toggling an individual feature removes 'all' if present
        const without = prev.filter(f => f !== 'all' && f !== opt.key);
        return prev.includes(opt.key) ? without : [...without, opt.key];
      });
    }
  }, { isActive: step === 'select_dev' });

  useInput((char, key) => {
    if (key.ctrl && char === 'u') { setCopyMode(true); setCopyInput(''); return; }
    if (exitCode !== null) {
      if (key.escape) {
        setStep('args_list');
        setLogs([]);
        setExitCode(null);
        setScrollOffset(0);
      }
      return;
    }
    if (key.ctrl && char === 'c') {
      userStoppedRef.current = true;
      childRef.current?.kill('SIGTERM');
      return;
    }
    if (key.upArrow)   { setScrollOffset(p => Math.min(maxScrollRef.current, p + 3)); return; }
    if (key.downArrow) { setScrollOffset(p => Math.max(0, p - 3)); return; }
    if (char === '/') {
      setFilterMode(true);
    }
  }, { isActive: step === 'running' && !filterMode && !copyMode });

  useInput((_char, key) => {
    if (key.escape) { setCopyMode(false); setCopyInput(''); }
  }, { isActive: step === 'running' && copyMode });

  // Filter mode input — Escape exits filter mode
  useInput((_char, key) => {
    if (key.escape) {
      setFilterMode(false);
    }
  }, { isActive: step === 'running' && filterMode });

  // Mouse wheel scroll — active only while running and not in filter mode
  useEffect(() => {
    if (step !== 'running' || filterMode) return;

    // Enable mouse reporting (basic + SGR extended mode)
    process.stdout.write('\x1B[?1000h\x1B[?1006h');

    const handleData = (data: Buffer) => {
      const str = data.toString();
      // SGR format: ESC[<64;x;yM = scroll up, ESC[<65;x;yM = scroll down
      if (/\x1B\[<6[45];/.test(str)) {
        if (str.includes('\x1B[<64;')) setScrollOffset(p => Math.min(maxScrollRef.current, p + 1));
        if (str.includes('\x1B[<65;')) setScrollOffset(p => Math.max(0, p - 1));
        return;
      }
      // X10 fallback: ESC[M + 3 bytes, button byte 96=scroll up, 97=scroll down
      if (str.startsWith('\x1B[M') && str.length >= 6) {
        const btn = str.charCodeAt(3) - 32;
        if (btn === 64) setScrollOffset(p => Math.min(maxScrollRef.current, p + 1));
        if (btn === 65) setScrollOffset(p => Math.max(0, p - 1));
      }
    };

    process.stdin.on('data', handleData);
    return () => {
      process.stdout.write('\x1B[?1000l\x1B[?1006l');
      process.stdin.off('data', handleData);
    };
  }, [step, filterMode]);

  // Reset scroll when filter changes
  useEffect(() => { setScrollOffset(0); }, [filterText]);

  // ── Log window ────────────────────────────────────────────────────────────

  const filteredLogs = filterText
    ? logs.filter(l => l.toLowerCase().includes(filterText.toLowerCase()))
    : logs;
  const maxScroll       = Math.max(0, filteredLogs.length - visibleLines);
  maxScrollRef.current  = maxScroll;
  const offset          = Math.min(scrollOffset, maxScroll);
  const end         = filteredLogs.length - offset;
  const start       = Math.max(0, end - visibleLines);
  const visibleLogs = filteredLogs.slice(start, end);

  // ── Render helpers ────────────────────────────────────────────────────────

  const argIsSet: Record<string, boolean> = {
    shell:           useShell,
    db:              !!dbName,
    port:            httpPort !== null,
    module:          !!moduleName,
    auto_update:     autoUpdate,
    install:         !!installName,
    stop_after_init: stopAfterInit,
    no_http:         noHttp,
    dev:             devFeatures.length > 0,
  };
  const argDisplay: Record<string, string> = {
    db:     dbName,
    port:   httpPort !== null ? String(httpPort) : '',
    module: moduleName,
    install: installName,
    dev:    devFeatures.length > 0 ? devFeatures.join(',') : '',
  };

  const activeService = activeServiceRef.current;
  const activePort = activeService ? (activePortRef.current ?? httpPortForBranch(activeService.branch)) : null;

  // ── JSX ───────────────────────────────────────────────────────────────────

  if (step === 'running' && activeService) {
    return (
      <Box flexGrow={1} flexDirection="column" paddingX={2} paddingY={1} gap={1}>
        {/* URLs */}
        <Box borderStyle="round" borderColor="gray" paddingX={2} paddingY={0} flexDirection="column">
          <Text color="yellow">{`http://localhost:${activePort}`}</Text>
          <Text color="yellow">{`http://localhost:${activePort}/web/database/manager`}</Text>
        </Box>

        {/* Filter */}
        <Box borderStyle="round" borderColor={filterMode ? 'cyan' : 'gray'} paddingX={2} paddingY={0} flexDirection="row" gap={1}>
          <Text color={textColor} dimColor>{'filtre ›'}</Text>
          {filterMode ? (
            <TextInput
              value={filterText}
              onChange={setFilterText}
              onSubmit={() => setFilterMode(false)}
              placeholder="rechercher dans les logs…"
            />
          ) : (
            <Text color={filterText ? 'white' : 'gray'} dimColor={!filterText}>
              {filterText || 'appuyer sur / pour filtrer'}
            </Text>
          )}
          {filterText !== '' && (
            <Text color={textColor} dimColor>({filteredLogs.length})</Text>
          )}
        </Box>

        {/* Logs */}
        <Box borderStyle="round" borderColor="gray" paddingX={1} flexDirection="column" height={logBoxHeight} overflow="hidden">
          {visibleLogs.length === 0 ? (
            <Text color={textColor} dimColor>En attente des logs…</Text>
          ) : (
            visibleLogs.map((line, i) => <LogLine key={start + i} line={line} idx={start + i} />)
          )}
        </Box>

        {/* Controls */}
        <Box>
          {copyMode ? (
            <Box flexDirection="row" gap={1}>
              <Text color="white">Copier les dernières</Text>
              <TextInput
                value={copyInput}
                onChange={setCopyInput}
                onSubmit={(val) => {
                  const n = parseInt(val, 10);
                  if (!isNaN(n) && n > 0) {
                    const result = copyToClipboard(logs.slice(-n).join('\n'));
                    setCopyResult(result);
                  }
                  setCopyMode(false);
                  setCopyInput('');
                }}
                placeholder="N"
              />
              <Text color="white">ligne(s)  ·  Échap annuler</Text>
            </Box>
          ) : filterMode ? (
            <Text color={textColor} dimColor>taper pour filtrer  ·  ↵ valider  ·  Échap quitter filtre</Text>
          ) : exitCode === null ? (
            <Box flexDirection="row" gap={1}>
              {copyResult && <Text color={copyResult === 'ok' ? 'green' : 'red'}>{copyResult === 'ok' ? '✓ Copié !' : '✗ Échec'}</Text>}
              <Text color={textColor} dimColor>↑↓/scroll  ·  / filtrer  ·  Ctrl+U copier  ·  Ctrl+C arrêter</Text>
            </Box>
          ) : (
            <Box flexDirection="row" gap={1}>
              {copyResult && <Text color={copyResult === 'ok' ? 'green' : 'red'}>{copyResult === 'ok' ? '✓ Copié !' : '✗ Échec'}</Text>}
              <Text color={textColor} dimColor>↑↓/scroll  ·  / filtrer  ·  Ctrl+U copier  ·  Échap retour</Text>
            </Box>
          )}
        </Box>
      </Box>
    );
  }

  return (
    <Box flexDirection="row" flexGrow={1}>
      <LeftPanel width={leftWidth} primaryColor={getPrimaryColor(config)} textColor={textColor} />

      <Box flexGrow={1} flexDirection="column" paddingX={3} paddingY={2} gap={1}>
        <Text color={getSecondaryColor(config)} bold>Démarrer Service Odoo</Text>

        {/* ── auto-start error ── */}
        {autoStartError && (
          <Box flexDirection="column" gap={1} marginTop={1}>
            <Text color="red">{autoStartError}</Text>
            <Text color={textColor} dimColor>
              Services disponibles :{' '}
              {services.length === 0
                ? 'aucun'
                : services.map(s => s.name).join(', ')}
            </Text>
            <Box marginTop={1}>
              <Text color={textColor} dimColor>Échap retour</Text>
            </Box>
          </Box>
        )}

        {/* ── select ── */}
        {!autoStartError && step === 'select' && services.length === 0 && (
          <Box flexDirection="column" gap={1} marginTop={1}>
            <Text color="yellow">Aucun service configuré.</Text>
            <Text color={textColor} dimColor>
              Créez d'abord un service via « Configurer Service Odoo ».
            </Text>
            <Box marginTop={1}>
              <Text color={textColor} dimColor>Échap retour</Text>
            </Box>
          </Box>
        )}

        {!autoStartError && step === 'select' && services.length > 0 && (
          <Box flexDirection="column" gap={0} marginTop={1}>
            {services.map((svc, i) => {
              const isSel = i === selected;
              return (
                <Text
                  key={svc.name}
                  color={isSel ? 'black' : 'white'}
                  backgroundColor={isSel ? cursorColor : undefined}
                  bold={isSel}
                >
                  {` ${isSel ? '▶' : ' '} ${svc.name}  `}
                  <Text color={isSel ? 'black' : 'gray'} dimColor={!isSel}>
                    {svc.branch}{svc.useEnterprise ? ' · Enterprise' : ''}
                  </Text>
                </Text>
              );
            })}
            <Box marginTop={1}>
              <Text color={textColor} dimColor>↑↓ naviguer  ·  ↵ sélectionner  ·  Échap retour</Text>
            </Box>
          </Box>
        )}

        {/* ── args_list ── */}
        {step === 'args_list' && (
          <Box flexDirection="column" gap={0} marginTop={1}>
            <Text color="white">Arguments supplémentaires :</Text>
            <Box flexDirection="column" gap={0} marginTop={1}>
              {ARGS_ITEMS.map((item, i) => {
                const isSel    = i === argsCursor;
                const isAction = item.type === 'action';
                const isSet    = argIsSet[item.key] ?? false;
                const display  = argDisplay[item.key] ?? '';
                return (
                  <Box key={item.key} flexDirection="row" gap={1}>
                    {isAction ? (
                      <Text
                        color={isSel ? 'black' : 'green'}
                        backgroundColor={isSel ? 'green' : undefined}
                        bold
                      >
                        {` ${isSel ? '▶' : ' '} ${item.label}`}
                      </Text>
                    ) : (
                      <>
                        <Text
                          color={isSel ? 'black' : 'white'}
                          backgroundColor={isSel ? cursorColor : undefined}
                          bold={isSel}
                        >
                          {` ${isSel ? '▶' : ' '} ${isSet ? '[✓]' : '[ ]'} ${item.label}`}
                        </Text>
                        {display && <Text color={getPrimaryColor(config)}>{display}</Text>}
                      </>
                    )}
                  </Box>
                );
              })}
            </Box>
            {warnNoDb && (
              <Box marginTop={1}>
                <Text color="yellow">⚠  -u/-i nécessite un -d (base de données non définie)</Text>
              </Box>
            )}
            <Box marginTop={1}>
              <Text color={textColor} dimColor>↑↓ naviguer  ·  ↵/Espace basculer  ·  Échap retour</Text>
            </Box>
          </Box>
        )}

        {/* ── select_dev ── */}
        {step === 'select_dev' && (
          <Box flexDirection="column" gap={0} marginTop={1}>
            <Text color="white">Options --dev <Text color={textColor} dimColor>(plusieurs sélections possibles)</Text></Text>
            <Box flexDirection="column" gap={0} marginTop={1}>
              {DEV_OPTIONS.map((opt, i) => {
                const isSel     = i === devCursor;
                const isChecked = devFeatures.includes(opt.key);
                return (
                  <Box key={opt.key} flexDirection="row" gap={1}>
                    <Text
                      color={isSel ? 'black' : 'white'}
                      backgroundColor={isSel ? cursorColor : undefined}
                      bold={isSel}
                    >
                      {` ${isSel ? '▶' : ' '} ${isChecked ? '[✓]' : '[ ]'} ${opt.label}`}
                    </Text>
                    <Text color={textColor} dimColor>{opt.description}</Text>
                  </Box>
                );
              })}
            </Box>
            {devFeatures.length > 0 && (
              <Box marginTop={1}>
                <Text color={getPrimaryColor(config)}>--dev {devFeatures.join(',')}</Text>
              </Box>
            )}
            <Box marginTop={1}>
              <Text color={textColor} dimColor>↑↓ naviguer  ·  ↵/Espace cocher  ·  Échap valider</Text>
            </Box>
          </Box>
        )}

        {/* ── input_db ── */}
        {step === 'input_db' && (
          <Box flexDirection="column" gap={1} marginTop={1}>
            <Text color="white">Base de données (-d) :</Text>
            <Box>
              <Text color={textColor} dimColor>{'› '}</Text>
              <TextInput
                value={inputValue}
                onChange={setInputValue}
                onSubmit={v => { setDbName(v.trim()); setStep('args_list'); }}
                placeholder="ma_base"
              />
            </Box>
            <Text color={textColor} dimColor>↵ valider  ·  Échap retour</Text>
          </Box>
        )}

        {/* ── input_port ── */}
        {step === 'input_port' && (
          <Box flexDirection="column" gap={1} marginTop={1}>
            <Text color="white">Port HTTP (-p) <Text color={textColor} dimColor>(vide = port du .conf)</Text> :</Text>
            <Box>
              <Text color={textColor} dimColor>{'› '}</Text>
              <TextInput
                value={inputValue}
                onChange={v => { setInputValue(v); setPortError(null); }}
                onSubmit={handlePortSubmit}
                placeholder="8069"
              />
            </Box>
            {portChecking && <Text color={textColor} dimColor>Vérification du port…</Text>}
            {portError && <Text color="red">{portError}</Text>}
            <Text color={textColor} dimColor>↵ valider  ·  Échap retour</Text>
          </Box>
        )}

        {/* ── input_module ── */}
        {step === 'input_module' && (
          <Box flexDirection="column" gap={1} marginTop={1}>
            <Text color="white">Module à mettre à jour (-u) :</Text>
            <Box>
              <Text color={textColor} dimColor>{'› '}</Text>
              <TextInput
                value={inputValue}
                onChange={setInputValue}
                onSubmit={v => { setModuleName(v.trim()); setStep('args_list'); }}
                placeholder="mon_module"
              />
            </Box>
            <Text color={textColor} dimColor>↵ valider  ·  Échap retour</Text>
          </Box>
        )}

        {/* ── input_install ── */}
        {step === 'input_install' && (
          <Box flexDirection="column" gap={1} marginTop={1}>
            <Text color="white">Module à installer (-i) :</Text>
            <Box>
              <Text color={textColor} dimColor>{'› '}</Text>
              <TextInput
                value={inputValue}
                onChange={setInputValue}
                onSubmit={v => { setInstallName(v.trim()); setStep('args_list'); }}
                placeholder="mon_module"
              />
            </Box>
            <Text color={textColor} dimColor>↵ valider  ·  Échap retour</Text>
          </Box>
        )}

      </Box>
    </Box>
  );
}
