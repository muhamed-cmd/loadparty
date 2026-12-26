export interface GateOptions {
  mode?: string;
  budgetP95Ttfb?: string;
  budgetLcpMobile?: string;
  budgetErrorRate?: string;
  failOnCaveats?: boolean;
}
export declare function evaluateBudgets(report: unknown, opts?: GateOptions): {ok:boolean; failures:string[]};
export declare function parseBudgets(opts: GateOptions): Record<string,number>;
export declare function apiOrigin(raw:string):string;
export declare function pollDeadline(deadlineAt?: string, explicitSeconds?:string, now?: number):number;
