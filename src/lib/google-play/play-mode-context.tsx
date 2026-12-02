'use client'

import { createContext, useContext, type ReactNode } from 'react'

const PlayModeContext = createContext(false)

export function PlayModeProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return <PlayModeContext.Provider value={enabled}>{children}</PlayModeContext.Provider>
}

export function usePlayMode() {
  return useContext(PlayModeContext)
}
