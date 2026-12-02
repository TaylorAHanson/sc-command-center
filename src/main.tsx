import React from 'react'
import ReactDOM from 'react-dom/client'
import { stripLegacyEnvParam } from './contentEnv'
import { liftLinkedPlace } from './linkedPlace'
import { takeOAuthOutcome } from './schedules'
import { takeStudioLink } from './studioLink'
import { Root } from './Root.tsx'
import './index.css'

// Before anything reads the address, so no link built from it carries the old workspace.
stripLegacyEnvParam()
// Likewise the outcome of connecting an account, which is shown once and not kept in links.
takeOAuthOutcome()
// Likewise a link from another app asking Widget Studio to start a widget (studioLink.ts).
takeStudioLink()
// A link names its view in the query, which survives the sign-in; the app reads it from the hash.
liftLinkedPlace()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
)
