import { useNavigate } from '@tanstack/react-router'
import type { ResourceKind } from '@agentweave/protocol'
import { CentralResourceList } from './central-resource-list'
import { useAppContext } from '../../lib/app-context'
import { resourceKey } from '../../lib/api'

export function ResourcesPage({ kind }: { kind: ResourceKind }) {
  const {
    data,
    syncStatuses,
    syncChecking,
    syncError,
    checkSync,
    setOpenedResource,
    previewSync,
    previewResource,
  } = useAppContext()
  const navigate = useNavigate()
  if (!data) return null
  return (
    <CentralResourceList
      key={kind}
      kind={kind}
      onKindChange={(next) =>
        void navigate({ to: '/resources', search: { kind: next } })
      }
      data={data}
      syncStatuses={syncStatuses}
      syncChecking={syncChecking}
      syncError={syncError}
      onCheckSync={checkSync}
      onOpen={(resource, resourceKind) => {
        if (resource)
          setOpenedResource({
            resource,
            kind: resource.kind,
            revision: data.resourceRevisions[resourceKey(resource)],
          })
        else if (resourceKind)
          setOpenedResource({ resource: null, kind: resourceKind })
      }}
      onPreviewSync={previewSync}
      onPreviewResource={previewResource}
      onGoLocal={() => void navigate({ to: '/local' })}
    />
  )
}
