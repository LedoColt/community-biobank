import { useEffect, useRef, useState } from 'react'
import { ApiError, api, errorMessage, type User } from '../api'

export type ApplicationStatus = 'submitted' | 'invited' | 'ineligible' | 'withdrawn' | 'invitation_cancelled'

export type Application = {
  id: string
  studyId: number
  studyTitle: string
  applicantName: string | null
  applicantEmail: string | null
  decisionNote: string | null
  age: number
  diagnosis: string
  history: string
  medications: string
  status: ApplicationStatus
  submittedAt: string
  updatedAt: string
}

type Snapshot = {
  owner: User
  applications: Application[]
  error: string
  revision: number
  visit: string | null
}

export default function useApplications(user: User | null, visit: string | null, onSessionInvalid: (user: User) => void) {
  const endpoint = user?.role === 'admin' ? '/api/admin/applications' : '/api/applications'
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [revision, setRevision] = useState(0)
  const loadedOwner = useRef<User | null>(null)
  const request = useRef<AbortController | null>(null)
  const current = snapshot?.owner === user ? snapshot : null

  useEffect(() => {
    if (!user || (visit === null && loadedOwner.current === user)) return

    const controller = new AbortController()
    request.current = controller
    api<{ applications: Application[] }>(endpoint, { signal: controller.signal })
      .then(({ applications }) => {
        if (controller.signal.aborted) return
        loadedOwner.current = user
        setSnapshot({ owner: user, applications, error: '', revision, visit })
      })
      .catch(error => {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          onSessionInvalid(user)
          return
        }
        loadedOwner.current = user
        setSnapshot(previous => ({
          owner: user,
          applications: previous?.owner === user ? previous.applications : [],
          error: errorMessage(error),
          revision,
          visit,
        }))
      })
    return () => controller.abort()
  }, [endpoint, onSessionInvalid, revision, user, visit])

  function updateApplications(update: (applications: Application[]) => Application[]) {
    if (!user) return
    request.current?.abort()
    setSnapshot(previous => ({
      owner: user,
      applications: update(previous?.owner === user ? previous.applications : []),
      error: '',
      revision,
      visit,
    }))
  }

  return {
    endpoint,
    applications: current?.applications ?? [],
    loadError: current?.error ?? '',
    loading: current === null,
    refreshing: current?.revision !== revision,
    checkingVisit: visit !== null && (current?.visit !== visit || current.revision !== revision),
    refresh: () => setRevision(value => value + 1),
    updateApplications,
  }
}

export type ApplicationList = ReturnType<typeof useApplications>
