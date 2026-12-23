import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, createHttpApi, createMockApi, localStoragePersistence, storageGuestTokenStore, storageTokenStore, type ChangeTopic, type FramelineApi, type FramelineHttpApi, fetchServerFeatures, type ServerFeatures } from '@frameline/shared'
import { payStudioCheckout } from './razorpay'
import { makeWebCopy } from './webCopy'

const STORAGE_KEY = 'frameline.mock.v1'
/** Set to the API origin (e.g. http://localhost:8787) to use the real backend instead of sample data. */
export const API_URL: string | undefined = import.meta.env.VITE_API_URL || undefined

/** Which studio is open, for people in more than one (none stored = their first). */
const STUDIO_KEY = 'frameline.studio'
export const chosenStudio = (): string | undefined => { try { return localStorage.getItem(STUDIO_KEY) || undefined } catch { return undefined } }
export function chooseStudio(id: string | undefined) {
  try { if (id) localStorage.setItem(STUDIO_KEY, id); else localStorage.removeItem(STUDIO_KEY) } catch { /* storage unavailable */ }
}

export const tokenStore = storageTokenStore('frameline.tokens')

/** Sample data in localStorage; other tabs' changes arrive through the `storage` event, so tabs don't overwrite each other. */
function mockApi(): FramelineApi {
  return createMockApi(localStoragePersistence(STORAGE_KEY))
}

/**
 * Picks the data source. With VITE_API_URL set, the HTTP client talks to apps/api (/v1) with
 * token refresh, retries and live updates; otherwise an in-memory mock (persisted to localStorage)
 * keeps the app fully usable offline.
 */
export function createApi(): FramelineApi {
  if (!API_URL) {
    // A production build without VITE_API_URL would quietly run on sample data -- a demo studio a real
    // photographer could "sign in" to. Refuse instead, unless a demo build asks for it.
    if (import.meta.env.PROD && import.meta.env.VITE_ALLOW_SAMPLE_DATA !== '1') {
      throw new Error('This build has no VITE_API_URL. Set it, or build a demo with VITE_ALLOW_SAMPLE_DATA=1.')
    }
    return mockApi()
  }
  return createHttpApi({
    baseUrl: API_URL,
    tokens: tokenStore,
    studioId: chosenStudio,
    guestTokens: storageGuestTokenStore(),
    payCheckout: payStudioCheckout,
    makeWebCopy,
    uploadConcurrency: 4,
    onUnauthorized: () => {
      if (!location.pathname.startsWith('/login')) location.assign(`/login?expired=1&from=${encodeURIComponent(location.pathname + location.search)}`)
    },
  })
}

export function resetDemoData() {
  try { localStorage.removeItem(STORAGE_KEY) } catch { /* ignore */ }
  location.reload()
}

const ApiCtx = createContext<FramelineApi | null>(null)

/** Turns any thrown value into a sentence people can act on. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429) return 'Too many attempts. Wait a moment and try again.'
    if (err.status === 0 || err.code === 'network_error') return 'Can’t reach Frameline. Check your connection and try again.'
    return err.detail || err.message
  }
  if (err instanceof Error) return err.message
  return 'Something unexpected happened.'
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      // Don't retry client errors (401/403/404/422); the HTTP client already retries network/5xx.
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 1,
    },
    mutations: { retry: 0 },
  },
})

/** Which query-key roots to refresh when the backend announces a change. */
const TOPIC_KEYS: Record<ChangeTopic, string[]> = {
  events: ['events', 'event', 'needs-you', 'event-stats', 'studio-stats'],
  albums: ['albums'],
  photos: ['photos', 'photo', 'needs-you', 'event-stats', 'studio-stats', 'downloads'],
  studio: ['studio', 'drive'],
  usage: ['usage', 'wallet'],
  guests: ['guests', 'access-requests', 'needs-you', 'event-stats'],
  activity: ['activity', 'event-stats', 'studio-stats'],
  misc: ['drive-imports', 'films', 'zips', 'downloads', 'cameras', 'qrs', 'broadcasts', 'tickets', 'team', 'watermark', 'website', 'enquiries', 'ledger', 'orders', 'wallet', 'studio-stats'],
}

function LiveUpdates({ api }: { api: FramelineApi }) {
  const qc = useQueryClient()
  useEffect(() => api.subscribe((topic) => {
    for (const key of TOPIC_KEYS[topic] ?? []) qc.invalidateQueries({ queryKey: [key] })
  }), [api, qc])
  return null
}

export function ApiProvider({ children, api: given }: { children: ReactNode; api?: FramelineApi }) {
  const api = useMemo(() => given ?? createApi(), [given])
  return (
    <ApiCtx.Provider value={api}>
      <QueryClientProvider client={queryClient}>
        <LiveUpdates api={api} />
        {children}
      </QueryClientProvider>
    </ApiCtx.Provider>
  )
}

export function useApi() {
  const api = useContext(ApiCtx)
  if (!api) throw new Error('useApi must be used inside <ApiProvider>')
  return api
}

/** The HTTP client (with `auth.*`) when running against the real API, else null. */
export function useHttpApi(): FramelineHttpApi | null {
  const api = useApi()
  return 'auth' in api ? (api as FramelineHttpApi) : null
}

/** The server's run-time switches (AI features, payments, invoice seller), asked once per visit. */
export function useServerFeatures(): ServerFeatures {
  return useQuery({ queryKey: ['server-features'], queryFn: () => fetchServerFeatures(API_URL), staleTime: Infinity }).data ?? { ai: false, payments: false, email: false, drive: false, driveImport: false }
}
