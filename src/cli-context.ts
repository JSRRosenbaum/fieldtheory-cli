import type { Command, Option } from 'commander';

export interface CliHelpers {
  safe: (fn: (...args: any[]) => Promise<void>) => (...args: any[]) => Promise<void>;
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
