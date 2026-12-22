import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router-dom'
import { ToastProvider, TooltipProvider } from '@frameline/ui'
import { ApiProvider } from './lib/api'
import { AuthProvider } from './lib/auth'
import { UploadProvider } from './layout/UploadDock'
import { router } from './routes'
// Shown inside Studio AutoPilot: says hello to the dashboard before anything renders.
import './lib/embed'
import './index.css'

// After a new release the page a tab still has open asks for files that are gone: load the new one (once, so a
// real outage doesn't reload for ever).
window.addEventListener('vite:preloadError', (e) => {
  try {
    if (Date.now() - Number(sessionStorage.getItem('frameline.reloaded') ?? 0) < 60_000) return
    sessionStorage.setItem('frameline.reloaded', String(Date.now()))
  } catch { return }
  e.preventDefault()
  location.reload()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <ApiProvider>
        <AuthProvider>
          <TooltipProvider>
            <UploadProvider>
              <RouterProvider router={router} />
            </UploadProvider>
          </TooltipProvider>
        </AuthProvider>
      </ApiProvider>
    </ToastProvider>
  </StrictMode>,
)
