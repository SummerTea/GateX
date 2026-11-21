import type { MemberRole, Team } from '../types'

export const MOCK_PASSWORD = 'gatex123'
export const MOCK_TOTP_CODE = '123456'

export const teams: Record<number, Team> = {
  1: { id: 1, code: 'root', name: '总部', path: '/1/' },
  2: { id: 2, code: 'rd', name: '研发中心', path: '/1/2/' },
  3: { id: 3, code: 'platform', name: '平台组', path: '/1/2/3/' },
  4: { id: 4, code: 'mkt', name: '市场部', path: '/1/4/' }
}

export interface SeedMember {
  member_id: number
  team_id: number
  role: MemberRole
}

export interface SeedPerson {
  id: number
  email: string
  display_name: string
  /** Upstream user role of the person's member rows. */
  upstream_role: 'admin' | 'user'
  must_change_password: boolean
  /** Platform-admin row protected by TOTP; the valid code is MOCK_TOTP_CODE. */
  totp?: boolean
  password: string
  members: SeedMember[]
}

export const people: SeedPerson[] = [
  {
    id: 1,
    email: 'admin@gatex.dev',
    display_name: '平台管理员',
    upstream_role: 'admin',
    must_change_password: false,
    password: MOCK_PASSWORD,
    members: [{ member_id: 1, team_id: 1, role: 'team_admin' }]
  },
  {
    id: 2,
    email: 'alice@gatex.dev',
    display_name: 'Alice',
    upstream_role: 'user',
    must_change_password: false,
    password: MOCK_PASSWORD,
    members: [
      { member_id: 2, team_id: 2, role: 'team_admin' },
      { member_id: 3, team_id: 3, role: 'team_admin' }
    ]
  },
  {
    id: 3,
    email: 'bob@gatex.dev',
    display_name: 'Bob',
    upstream_role: 'user',
    must_change_password: false,
    password: MOCK_PASSWORD,
    members: [{ member_id: 4, team_id: 3, role: 'team_member' }]
  },
  {
    id: 4,
    email: 'totp@gatex.dev',
    display_name: 'TOTP 管理员',
    upstream_role: 'admin',
    must_change_password: false,
    totp: true,
    password: MOCK_PASSWORD,
    members: [{ member_id: 5, team_id: 1, role: 'team_admin' }]
  },
  {
    id: 5,
    email: 'newbie@gatex.dev',
    display_name: 'Newbie',
    upstream_role: 'user',
    must_change_password: true,
    password: MOCK_PASSWORD,
    members: [{ member_id: 6, team_id: 3, role: 'team_member' }]
  }
]
