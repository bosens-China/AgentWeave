import { useMemo } from 'react'
import { Tree } from 'antd'
import type { TreeDataNode } from 'antd'

function sortNodes(nodes: TreeDataNode[]) {
  nodes.sort((a, b) => {
    const aDir = Boolean(a.children)
    const bDir = Boolean(b.children)
    if (aDir !== bDir) return aDir ? -1 : 1
    return String(a.title).localeCompare(String(b.title))
  })
  for (const node of nodes) {
    if (node.children) sortNodes(node.children)
  }
}

function buildPluginTree(files: string[]): TreeDataNode[] {
  const nodes: TreeDataNode[] = []
  for (const path of files) {
    const parts = path.split('/')
    let children = nodes
    for (let index = 0; index < parts.length; index++) {
      const key = parts.slice(0, index + 1).join('/')
      let node = children.find((item) => item.key === key)
      if (!node) {
        const isLeaf = index === parts.length - 1
        node = {
          key,
          title: parts[index],
          isLeaf,
          selectable: isLeaf,
          ...(!isLeaf && { children: [] }),
        }
        children.push(node)
      }
      if (node.children) children = node.children
    }
  }
  sortNodes(nodes)
  return nodes
}

export function PluginFileTree({
  files,
  selected,
  defaultExpandAll = false,
  onSelect,
}: {
  files: string[]
  selected: string | null
  defaultExpandAll?: boolean
  onSelect: (path: string) => void
}) {
  const treeData = useMemo(() => buildPluginTree(files), [files])
  return (
    <Tree
      aria-label="插件文件"
      blockNode
      showLine
      defaultExpandAll={defaultExpandAll}
      selectedKeys={selected ? [selected] : []}
      treeData={treeData}
      onSelect={(_, info) => {
        if (info.node.isLeaf) onSelect(String(info.node.key))
      }}
    />
  )
}
