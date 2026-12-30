/**
 * Date range search
 *
 * Paraşüt's `filter[date]` and `filter[issue_date]` match one exact day and
 * answer 400 ("is not a date") to anything else, so a range has to be applied
 * here: the pages are read from the API and the rows outside the range dropped.
 */
interface Page<T> {
    data: T[];
    meta?: {
        total_pages?: number | undefined;
    } | undefined;
}
export interface DateRangeQuery<T> {
    /** Reads one page. `day` is set when the API should filter on that exact day. */
    fetchPage: (request: {
        number: number;
        size: number;
        day?: string;
    }) => Promise<Page<T>>;
    /** Date of a row, YYYY-MM-DD */
    getDate: (row: T) => string | undefined;
    start?: string | undefined;
    end?: string | undefined;
    page: number;
    limit: number;
    /** True when fetchPage returns the newest date first: reading stops at the first older row. */
    newestFirst?: boolean;
}
export interface DateRangeResult<T> {
    data: T[];
    meta: {
        total_count: number;
        current_page: number;
        total_pages: number;
    };
}
/** Rows between `start` and `end` (both included, both optional), newest first. */
export declare function listByDateRange<T>(query: DateRangeQuery<T>): Promise<DateRangeResult<T>>;
export {};
//# sourceMappingURL=date-range.d.ts.map