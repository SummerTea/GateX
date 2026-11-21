/** A team as the API returns it: enough to build the tree from `parent_id`. */
export interface TreeTeam {
  id: number
  parent_id: number | null
  code: string
  name: string
  depth: number
}

export type TeamTreeNode<T extends TreeTeam = TreeTeam> = T & { children: Array<TeamTreeNode<T>> }

/**
 * Build the tree of the teams the actor can see. A team whose parent is not in the list (the actor's
 * scope root) becomes a root. Children keep the input order, which the API sorts by (depth, id).
 */
export function buildTeamTree<T extends TreeTeam>(teams: T[]): Array<TeamTreeNode<T>> {
  const byId = new Map<number, TeamTreeNode<T>>(teams.map((t) => [t.id, { ...t, children: [] }]))
  const roots: Array<TeamTreeNode<T>> = []
  for (const node of byId.values()) {
    const parent = node.parent_id === null ? undefined : byId.get(node.parent_id)
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  return roots
}

/** Depth-first order with the level below the shallowest visible team (parents before children). */
export function flattenTree<T extends TreeTeam>(roots: Array<TeamTreeNode<T>>): Array<{ team: TeamTreeNode<T>; level: number }> {
  const out: Array<{ team: TeamTreeNode<T>; level: number }> = []
  const walk = (nodes: Array<TeamTreeNode<T>>, level: number) => {
    for (const n of nodes) {
      out.push({ team: n, level })
      walk(n.children, level + 1)
    }
  }
  walk(roots, 0)
  return out
}

/** Ids of `id` and every team below it. */
export function descendantIds<T extends TreeTeam>(roots: Array<TeamTreeNode<T>>, id: number): number[] {
  const ids: number[] = []
  const collect = (n: TeamTreeNode<T>) => {
    ids.push(n.id)
    n.children.forEach(collect)
  }
  const find = (nodes: Array<TeamTreeNode<T>>): TeamTreeNode<T> | undefined => {
    for (const n of nodes) {
      if (n.id === id) return n
      const hit = find(n.children)
      if (hit) return hit
    }
    return undefined
  }
  const node = find(roots)
  if (node) collect(node)
  return ids
}
