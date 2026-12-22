import { useQueries } from '@tanstack/react-query'
import { ApiError, type ID, type Photo } from '@frameline/shared'
import { useApi } from '../../lib/api'

/** Resolve photo ids to photos (key root 'photo' refreshes on live changes). Missing photos are skipped. */
export function usePhotosByIds(ids: ID[], enabled = true) {
  const api = useApi()
  const results = useQueries({
    queries: ids.map((id) => ({ queryKey: ['photo', id], queryFn: () => api.getPhoto(id), enabled, retry: false, staleTime: 60_000 })),
  })
  return {
    photos: results.map((r) => r.data).filter((p): p is Photo => !!p),
    loading: results.some((r) => r.isLoading),
    /** Couldn't be loaded just now (not the same as deleted). */
    failed: results.filter((r) => r.isError && !(r.error instanceof ApiError && r.error.status === 404)).length,
    retry: () => results.forEach((r) => { if (r.isError) void r.refetch() }),
  }
}

/** Text that a spreadsheet would run as a formula (a guest can type anything as their name) is kept as text; phone numbers stay as they are. */
export const csvSafe = (v: string | number) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) && !/^[+-]?[\d\s.,()-]+$/.test(v) ? `'${v}` : String(v))

/** Real CSV download via Blob + anchor. */
export function downloadCsv(filename: string, header: string[], rows: (string | number)[][]) {
  const esc = (v: string | number) => {
    const s = csvSafe(v)
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const csv = [header, ...rows].map((r) => r.map(esc).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name
