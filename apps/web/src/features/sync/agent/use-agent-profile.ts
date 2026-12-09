import { useState } from 'react'
import { App } from 'antd'
import type { ResourceKind, Target } from '@agentweave/protocol'
import { request, errorMessage } from '../../../lib/api'

export function useAgentProfile(target: Target | null) {
  const { message } = App.useApp()
  const [profile, setProfile] = useState<ResourceKind[] | null>(null)
  const [savingProfile, setSavingProfile] = useState(false)
  async function saveProfile() {
    if (!target || !profile) return
    setSavingProfile(true)
    try {
      await request('set-profile', { targetId: target.id, kinds: profile })
      setProfile(null)
      message.success('已保存启动检查范围')
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setSavingProfile(false)
    }
  }
  return { profile, setProfile, savingProfile, saveProfile }
}
