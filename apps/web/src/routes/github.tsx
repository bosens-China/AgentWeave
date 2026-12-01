import { createFileRoute } from '@tanstack/react-router'
import { GithubSourcesPage } from '../features/github/github-sources-page'
import { useAppContext } from '../lib/app-context'
export const Route = createFileRoute('/github')({ component: GithubRoute })
function GithubRoute() {
  const {
    data,
    githubStatus,
    githubChecking,
    githubError,
    checkGithub,
    setAddGithub,
    load,
  } = useAppContext()
  if (!data) return null
  return (
    <GithubSourcesPage
      data={data}
      githubStatus={githubStatus}
      githubChecking={githubChecking}
      githubError={githubError}
      onCheckGithub={checkGithub}
      onAddGithub={() => setAddGithub(true)}
      onChanged={load}
    />
  )
}
