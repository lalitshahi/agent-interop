export type Kind = 'ok' | 'gap' | 'conflict' | 'note' | 'error';
export type Section = 'skills' | 'instructions' | 'mcp';

/** All paths in actions are relative to `Ctx.base`, with forward slashes. */
export type Action =
  | { type: 'link'; path: string; target: string; dir: boolean; fallback?: string }
  | { type: 'move'; from: string; to: string }
  | { type: 'remove'; path: string; why: string; recursive?: boolean }
  | { type: 'write'; path: string; content: string; summary: string };

export interface Finding {
  section: Section;
  kind: Kind;
  path: string;
  status: string;
  detail?: string;
  actions: Action[];
}

export type SymlinkFn = (target: string, path: string, type?: 'dir' | 'file' | 'junction') => void;

export interface Ctx {
  /** Folder being checked: the repo folder, or the home folder with --global. */
  base: string;
  global: boolean;
  all: boolean;
  platform: NodeJS.Platform;
  /** Injected in tests to simulate platforms where symlinks fail. */
  symlink?: SymlinkFn;
}

export interface Unit {
  id: string;
  scan(ctx: Ctx): Finding[];
}
