import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router-dom'
import { ToastProvider, TooltipProvider } from '@frameline/ui'
import { ApiProvider } from './lib/api'
import { initPwa } from './lib/pwa'
import { router } from './routes'
import './index.css'

initPwa()

// After a new release the page a tab still has open asks for files that are gone: load the new one, once.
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
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </ApiProvider>
    </ToastProvider>
  </StrictMode>,
)
