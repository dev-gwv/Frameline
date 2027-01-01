import { useSyncExternalStore } from 'react'

/** "Are you sure?" from anywhere: `if (!(await confirmFirst({...}))) return`. Shown by `ConfirmHost` in the app shell. */
export interface Question { title: string; body: string; confirmLabel: string; danger?: boolean }
interface Open extends Question { answer: (yes: boolean) => void }

let current: Open | null = null
const listeners = new Set<() => void>()
const put = (q: Open | null) => { current = q; listeners.forEach((l) => l()) }

export const confirmFirst = (q: Question) => new Promise<boolean>((resolve) => {
  current?.answer(false)
  put({ ...q, answer: resolve })
})
export const answerConfirm = (yes: boolean) => { const q = current; put(null); q?.answer(yes) }
export const useConfirmQuestion = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l) } }, () => current)
