/**
 * Date range search
 *
 * Paraşüt's `filter[date]` and `filter[issue_date]` match one exact day and
 * answer 400 ("is not a date") to anything else, so a range has to be applied
 * here: the pages are read from the API and the rows outside the range dropped.
 */

const API_PAGE_SIZE = 25;
const DAY_MS = 86_400_000;

interface Page<T> {
  data: T[];
  meta?: { total_pages?: number | undefined } | undefined;
}

export interface DateRangeQuery<T> {
  /** Reads one page. `day` is set when the API should filter on that exact day. */
  fetchPage: (request: { number: number; size: number; day?: string }) => Promise<Page<T>>;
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
  meta: { total_count: number; current_page: number; total_pages: number };
}

function parseDay(value: string, name: string): number {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    throw new Error(`${name} must be a valid date in YYYY-MM-DD format (got "${value}")`);
  }
  return time;
}

/** Rows between `start` and `end` (both included, both optional), newest first. */
export async function listByDateRange<T>(query: DateRangeQuery<T>): Promise<DateRangeResult<T>> {
  const { fetchPage, getDate, start, end, newestFirst = false } = query;
  const from = start ? parseDay(start, 'Start date') : undefined;
  const to = end ? parseDay(end, 'End date') : undefined;
  if (from !== undefined && to !== undefined && from > to) {
    throw new Error(`Start date (${start}) is after end date (${end})`);
  }

  const rows: T[] = [];
  const collect = (page: T[]): boolean => {
    let reachedOlder = false;
    for (const row of page) {
      const day = getDate(row)?.slice(0, 10);
      if (!day) continue;
      if (start && day < start) reachedOlder = true;
      else if (!end || day <= end) rows.push(row);
    }
    return reachedOlder;
  };
  const isLast = (response: Page<T>, number: number): boolean =>
    response.meta?.total_pages !== undefined
      ? number >= response.meta.total_pages
      : response.data.length < API_PAGE_SIZE;

  const readDay = async (day: string): Promise<void> => {
    for (let number = 1; ; number++) {
      const response = await fetchPage({ number, size: API_PAGE_SIZE, day });
      collect(response.data);
      if (isLast(response, number)) return;
    }
  };

  if (start && start === end) {
    await readDay(start);
  } else {
    const first = await fetchPage({ number: 1, size: API_PAGE_SIZE });
    const dayCount = from !== undefined && to !== undefined ? (to - from) / DAY_MS + 1 : Infinity;

    if (!newestFirst && dayCount < (first.meta?.total_pages ?? 1) - 1) {
      // A short range in a long list: asking day by day takes fewer requests
      for (let time = from!; time <= to!; time += DAY_MS) {
        await readDay(new Date(time).toISOString().slice(0, 10));
      }
    } else {
      let response = first;
      for (let number = 1; ; ) {
        const reachedOlder = collect(response.data);
        if ((newestFirst && reachedOlder) || isLast(response, number)) break;
        number += 1;
        response = await fetchPage({ number, size: API_PAGE_SIZE });
      }
    }
  }

  rows.sort((a, b) => (getDate(b) ?? '').localeCompare(getDate(a) ?? ''));
  const offset = (query.page - 1) * query.limit;
  return {
    data: rows.slice(offset, offset + query.limit),
    meta: {
      total_count: rows.length,
      current_page: query.page,
      total_pages: Math.ceil(rows.length / query.limit),
    },
  };
}
