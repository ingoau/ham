import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/outfit'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { LockGate } from './components/LockScreen'
import { trackInputModality } from './modality'
import './styles.css'

// Calls the app made just before HAM locked are refused once it has: that's expected, not an error.
window.addEventListener('unhandledrejection', (event) => {
  if (String((event.reason as Error | undefined)?.message ?? event.reason).includes('HAM is locked')) event.preventDefault()
})

trackInputModality()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <LockGate>
        <App />
      </LockGate>
    </ErrorBoundary>
  </StrictMode>
)
