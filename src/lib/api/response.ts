import { NextResponse } from 'next/server';

export function success(data: unknown, status = 200) {
  return NextResponse.json({ success: true, data }, { status });
}

export function created(data: unknown) {
  return NextResponse.json({ success: true, data }, { status: 201 });
}

/** more: what a list says about itself beside its pages. */
export function paginated(data: unknown[], meta: { page: number; limit: number; total: number }, more: Record<string, unknown> = {}) {
  return NextResponse.json({
    success: true,
    data,
    meta: {
      page: meta.page,
      limit: meta.limit,
      total: meta.total,
      total_pages: meta.limit > 0 ? Math.ceil(meta.total / meta.limit) : 0,
      ...more,
    },
  });
}

export function errorResponse(
  statusCode: number,
  code: string,
  message: string,
  details?: unknown
) {
  return NextResponse.json(
    {
      success: false,
      error: { code, message, ...(details ? { details } : {}) },
    },
    { status: statusCode }
  );
}
