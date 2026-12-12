import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/outfit'
import { App } from './App'
import { ApprovalWindow } from './components/ApprovalWindow'
import { ErrorBoundary } from './components/ErrorBoundary'
import { LockGate } from './components/LockScreen'
import { trackInputModality } from './modality'
import './styles.css'

// Calls the app made just before HAM locked are refused once it has: that's expected, not an error.
window.addEventListener('unhandledrejection', (event) => {
  if (String((event.reason as Error | undefined)?.message ?? event.reason).includes('HAM is locked')) event.preventDefault()
})

trackInputModality()

// An agent's request when HAM wasn't in front opens this page in a window of its own, showing only that.
const approvalOnly = location.hash === '#approval'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      {approvalOnly ? (
        <ApprovalWindow />
      ) : (
        <LockGate>
          <App />
        </LockGate>
      )}
    </ErrorBoundary>
  </StrictMode>
)
