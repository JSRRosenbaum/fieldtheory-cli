import type { Command, Option } from 'commander';

export interface CliSpinner {
  update: () => void;
  stop: () => void;
}

export interface CliHelpers {
  safe: (fn: (...args: any[]) => Promise<void>) => (...args: any[]) => Promise<void>;
  createSpinner: (renderLine: () => string) => CliSpinner;
  registerPathCommand: (namespace: Command, description: string, getPath: () => string) => void;
  registerDistributionCommand: (
    namespace: Command,
    name: 'categories' | 'domains',
    description: string,
    requireData: () => boolean,
    loadCounts: () => Promise<Record<string, number>>,
    printCounts: (counts: Record<string, number>) => void,
  ) => void;
}

export interface CliSharedFormatting {
  formatStarsDate: (value: string | null | undefined) => string;
  formatStarsNumber: (value: number | null | undefined) => string;
}

export interface CliSharedOptions {
  engineOption: () => Option;
}
