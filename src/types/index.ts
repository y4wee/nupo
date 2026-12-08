export interface OdooVersion {
  branch: string;
  path: string;
  pythonVersion?: string;
}

export interface PendingInstall {
  branch: string;
  path: string;
  lastCompletedStep: InstallStepId | null;
  pythonBin?: string;
}

/**
 * A "service" is derived at runtime from a .conf file found under
 * <versionPath>/config/ — see discoverServices() in services/odoo.ts.
 * Nothing here is persisted as-is; only odoo_service_overrides (the raw
 * custom path text) survives in config.json, keyed by confPath.
 */
export interface OdooServiceConfig {
  name: string;
  branch: string;
  versionPath: string;
  confPath: string;
  useEnterprise: boolean;
  customAddonsPaths: string[];
  rawCustomOverride: string;
}

export interface NupoConfig {
  initiated: boolean;
  python_installed: boolean;
  pip_installed: boolean;
  odoo_path_repo: string;
  odoo_versions: Record<string, OdooVersion>;
  pending_installs?: Record<string, PendingInstall>;
  odoo_service_overrides?: Record<string, string>;
  dump_path?: string;
  log_buffer_size?: number;
  primary_color?: string;
  secondary_color?: string;
  text_color?: string;
  cursor_color?: string;
  venv_installed?: boolean;
  ssh_configured?: boolean;
  to_update?: boolean;
}

export const DEFAULT_CONFIG: NupoConfig = {
  initiated: false,
  python_installed: false,
  pip_installed: false,
  odoo_path_repo: '',
  odoo_versions: {},
  pending_installs: {},
  odoo_service_overrides: {},
  log_buffer_size: 500,
  primary_color: '#9F0C58',
  secondary_color: '#E79439',
  text_color: '#848484',
  cursor_color: 'cyan',
};

export function sortedOdooVersions(versions: OdooVersion[]): OdooVersion[] {
  return [...versions].sort((a, b) => {
    const [aMaj = 0, aMin = 0] = a.branch.split('.').map(Number);
    const [bMaj = 0, bMin = 0] = b.branch.split('.').map(Number);
    return bMaj !== aMaj ? bMaj - aMaj : bMin - aMin;
  });
}

export function getPrimaryColor(config?: NupoConfig | null): string {
  return config?.primary_color ?? '#9F0C58';
}

export function getSecondaryColor(config?: NupoConfig | null): string {
  return config?.secondary_color ?? '#E79439';
}

export function getTextColor(config?: NupoConfig | null): string {
  return config?.text_color ?? '#848484';
}

export function getCursorColor(config?: NupoConfig | null): string {
  return config?.cursor_color ?? 'cyan';
}

export interface CliStartArgs {
  serviceName: string;
  db?: string;
  module?: string;
  install?: string;
  stopAfterInit: boolean;
  noHttp: boolean;
  shell: boolean;
  autoUpdate: boolean;
}

export type Screen = 'home' | 'init' | 'odoo' | 'database' | 'ide' | 'config' | 'changelog';
export type StepStatus = 'pending' | 'running' | 'success' | 'error';
export type InitStepId = 'python' | 'pip' | 'venv' | 'check_ssh' | 'odoo_path';

export interface InitStep {
  id: InitStepId;
  label: string;
  status: StepStatus;
  errorMessage?: string;
}

export type UpgradeStepId = 'update_community' | 'update_enterprise' | 'update_themes' | 'update_industry';

export interface UpgradeStep {
  id: UpgradeStepId;
  label: string;
  status: StepStatus;
  errorMessage?: string;
}

export type InstallStepId =
  | 'branch_input'
  | 'check_community'
  | 'check_enterprise'
  | 'check_python_version'
  | 'create_dir'
  | 'clone_community'
  | 'clone_enterprise'
  | 'clone_themes'
  | 'clone_industry'
  | 'create_venv'
  | 'install_requirements'
  | 'create_extras';

export interface InstallStep {
  id: InstallStepId;
  label: string;
  status: StepStatus;
  errorMessage?: string;
}

/** Structural type accepted by StepsPanel / ErrorPanel */
export interface AnyStep {
  id: string;
  label: string;
  status: StepStatus;
  errorMessage?: string;
}

export interface MenuOption {
  id: string;
  label: string;
  description: string;
  screen: Screen;
  visible: boolean;
}
