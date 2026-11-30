<template>
  <div class="mx-auto max-w-[1100px] space-y-8 px-6 py-8">
    <header>
      <h1 class="text-[20px] font-semibold leading-7 text-fg">AIStack 组件展示</h1>
    </header>

    <section class="space-y-3">
      <h2 class="text-emphasis font-semibold text-fg">色板</h2>
      <div v-for="group in swatchGroups" :key="group.name" class="space-y-1">
        <p class="text-caption text-fg-muted">{{ group.name }}</p>
        <div class="flex flex-wrap gap-1">
          <div v-for="[step, hex] in group.steps" :key="step" class="w-[84px]">
            <div class="h-8 rounded border border-border" :style="{ background: hex }"></div>
            <p class="mt-0.5 text-caption text-fg-muted">{{ step }}</p>
            <p class="text-caption text-fg-muted">{{ hex }}</p>
          </div>
        </div>
      </div>
      <div class="flex flex-wrap gap-2">
        <div v-for="v in semanticVars" :key="v" class="flex items-center gap-2 rounded border border-border bg-surface px-2 py-1">
          <span class="h-4 w-4 rounded border border-border-strong" :style="{ background: `var(${v})` }"></span>
          <span class="text-caption text-fg-muted">{{ v }}</span>
        </div>
      </div>
    </section>

    <section class="space-y-2">
      <h2 class="text-emphasis font-semibold text-fg">字阶</h2>
      <p class="text-caption text-fg">caption 12/16 辅助文字 Inter 0123456789</p>
      <p class="text-body text-fg">body 13/20 正文文字 Inter 0123456789</p>
      <p class="text-emphasis text-fg">emphasis 14/20 强调正文 Inter 0123456789</p>
      <p class="text-body text-fg-muted">text-fg-muted 次要文字</p>
    </section>

    <section class="space-y-3">
      <h2 class="text-emphasis font-semibold text-fg">按钮</h2>
      <div v-for="size in (['sm', 'md', 'lg'] as const)" :key="size" class="flex flex-wrap items-center gap-2">
        <span class="w-8 text-caption text-fg-muted">{{ size }}</span>
        <GxButton :size="size" variant="primary">主要按钮</GxButton>
        <GxButton :size="size">默认按钮</GxButton>
        <GxButton :size="size" variant="danger">危险按钮</GxButton>
        <GxButton :size="size" variant="text">文字按钮</GxButton>
        <GxButton :size="size" variant="link">链接按钮</GxButton>
        <GxButton :size="size" variant="primary" loading>加载中</GxButton>
        <GxButton :size="size" disabled>禁用</GxButton>
        <GxButton :size="size" variant="primary">
          <template #icon><GxIcon name="plus" /></template>
          新建
        </GxButton>
      </div>
    </section>

    <section class="space-y-3">
      <h2 class="text-emphasis font-semibold text-fg">表单控件</h2>
      <div class="grid gap-4 md:grid-cols-3">
        <GxInput v-model="form.name" label="名称" placeholder="请输入名称" required />
        <GxInput v-model="form.name" label="带图标" placeholder="搜索密钥">
          <template #prefix><GxIcon name="key" /></template>
        </GxInput>
        <GxInput v-model="form.bad" label="错误状态" error="该字段不能为空" />
        <GxInput v-model="form.name" label="禁用" disabled />
        <GxSelect v-model="form.role" :options="roleOptions" />
        <GxSelect v-model="form.role" :options="roleOptions" disabled />
        <GxSearchInput v-model="form.keyword" />
        <GxDateRangePicker v-model:start-date="form.start" v-model:end-date="form.end" />
        <div class="flex items-center gap-3">
          <GxToggle v-model="form.on" />
          <GxToggle :model-value="false" />
          <GxToggle :model-value="true" disabled />
          <span class="inline-flex items-center text-body text-fg">
            帮助提示
            <GxTooltip content="这是一段帮助说明文字。" />
          </span>
        </div>
      </div>
      <GxTextArea v-model="form.note" label="备注" placeholder="请输入备注" hint="最多 200 字" />
    </section>

    <section class="space-y-3">
      <h2 class="text-emphasis font-semibold text-fg">标签与状态</h2>
      <div class="flex flex-wrap items-center gap-2">
        <GxTag>中性</GxTag>
        <GxTag tone="brand">品牌</GxTag>
        <GxTag tone="success">成功</GxTag>
        <GxTag tone="warning">警告</GxTag>
        <GxTag tone="danger">危险</GxTag>
        <GxStatusBadge status="active" label="启用" />
        <GxStatusBadge status="inactive" label="停用" />
        <GxStatusBadge status="error" label="异常" />
        <GxStatusBadge status="unknown" label="未知" />
        <GxSpinner size="sm" />
        <GxSpinner />
        <GxSpinner size="lg" />
        <GxSkeleton width="120" height="16" />
      </div>
      <div class="grid gap-3 md:grid-cols-3">
        <GxStatCard title="今日请求" :value="128430" :icon="statIcon" :change="12" change-type="up" />
        <GxStatCard title="错误率" value="0.4%" :icon="statIcon" icon-variant="danger" :change="3" change-type="down" />
        <GxStatCard title="活跃成员" :value="42" :icon="statIcon" icon-variant="success" />
      </div>
    </section>

    <section class="space-y-3">
      <h2 class="text-emphasis font-semibold text-fg">数据表格</h2>
      <div class="max-w-[860px] overflow-hidden rounded-lg border border-border bg-surface" data-testid="main-table">
        <GxDataTable
          :columns="columns"
          :data="pagedRows"
          row-key="id"
          selectable
          v-model:selected-keys="selected"
        >
          <template #cell-status="{ value }">
            <GxStatusBadge :status="value === '启用' ? 'active' : 'inactive'" :label="value" />
          </template>
          <template #cell-role="{ value }">
            <GxTag :tone="value === '管理员' ? 'brand' : 'neutral'">{{ value }}</GxTag>
          </template>
          <template #cell-actions="{ row }">
            <RowActions :inline="{ key: 'edit', label: '编辑', icon: 'pencil' }" :items="rowItems" :handler="(k) => void toast.info(`${row.name}：${k}`)" />
          </template>
        </GxDataTable>
        <GxPagination v-model:page="page" v-model:page-size="pageSize" :total="allRows.length" />
      </div>
      <div class="grid gap-3 md:grid-cols-2">
        <div class="overflow-hidden rounded-lg border border-border bg-surface">
          <GxDataTable :columns="columns.slice(0, 3)" :data="[]" />
        </div>
        <div class="overflow-hidden rounded-lg border border-border bg-surface">
          <GxDataTable :columns="columns.slice(0, 3)" :data="[]" loading />
        </div>
      </div>
      <div class="rounded-lg border border-border bg-surface">
        <GxEmptyState title="暂无成员" description="邀请成员加入后将在这里显示" action-text="邀请成员" @action="toast.info('邀请成员')" />
      </div>
    </section>

    <section class="space-y-3">
      <h2 class="text-emphasis font-semibold text-fg">浮层</h2>
      <div class="flex flex-wrap items-center gap-2">
        <GxButton @click="modal = 'sm'">小型对话框 384</GxButton>
        <GxButton @click="modal = 'md'">标准对话框 512</GxButton>
        <GxButton @click="modal = 'lg'">大型对话框 672</GxButton>
        <GxButton @click="modal = 'xl'">超大对话框 896</GxButton>
        <GxButton variant="danger" @click="confirmOpen = true">确认对话框</GxButton>
        <GxButton @click="drawer = 'sm'">抽屉 384</GxButton>
        <GxButton @click="drawer = 'md'">抽屉 448</GxButton>
        <GxButton @click="drawer = 'lg'">抽屉 672</GxButton>
        <GxButton @click="drawer = 'xl'">抽屉 1152</GxButton>
        <GxDropdown :items="menuItems" @select="(k) => toast.info(`选择了 ${k}`)">
          <template #trigger="{ open }">
            <GxButton>
              下拉菜单
              <template #icon><GxIcon name="chevronDown" :class="open && 'rotate-180'" /></template>
            </GxButton>
          </template>
        </GxDropdown>
        <GxDropdown>
          <template #trigger><GxButton variant="text">自定义菜单</GxButton></template>
          <GxDropdownItem><template #icon><GxIcon name="settings" /></template>设置</GxDropdownItem>
          <GxDropdownItem disabled>已禁用</GxDropdownItem>
          <GxDropdownItem danger><template #icon><GxIcon name="logout" /></template>退出登录</GxDropdownItem>
        </GxDropdown>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <GxButton @click="toast.success('保存成功')">成功提示</GxButton>
        <GxButton @click="toast.error('请求失败，请稍后重试')">错误提示</GxButton>
        <GxButton @click="toast.warning('额度即将用尽')">警告提示</GxButton>
        <GxButton @click="toast.info('已复制到剪贴板')">信息提示</GxButton>
      </div>
    </section>

    <section class="space-y-2">
      <h2 class="text-emphasis font-semibold text-fg">图标</h2>
      <div class="flex flex-wrap gap-3 text-icon">
        <span v-for="name in iconNames" :key="name" class="flex w-20 flex-col items-center gap-1">
          <GxIcon :name="name" size="20px" />
          <span class="text-caption text-fg-muted">{{ name }}</span>
        </span>
      </div>
    </section>

    <GxModal :show="modal !== null" title="对话框标题" :size="modal ?? 'md'" @close="modal = null">
      <p class="text-body text-fg-muted">对话框内容区域，宽度由 size 决定。</p>
      <div class="mt-4">
        <GxInput v-model="form.name" class="gx-form-item" label="名称" />
        <GxDateRangePicker v-model:start-date="form.start" v-model:end-date="form.end" />
      </div>
      <template #footer>
        <GxButton @click="modal = null">取消</GxButton>
        <GxButton variant="primary" @click="modal = null">确定</GxButton>
      </template>
    </GxModal>

    <GxConfirmDialog
      :show="confirmOpen"
      title="删除成员"
      message="删除后不可恢复，确定要删除该成员吗？"
      danger
      @confirm="onConfirm"
      @cancel="confirmOpen = false"
    />

    <GxDrawer :show="drawer !== null" title="抽屉标题" :size="drawer ?? 'md'" @close="drawer = null">
      <div>
        <GxInput v-model="form.name" class="gx-form-item" label="名称" />
        <GxTextArea v-model="form.note" class="gx-form-item" label="备注" />
        <div class="gx-form-item flex items-center gap-2">
          <GxSelect v-model="form.role" :options="roleOptions" class="w-40" />
          <GxDropdown :items="menuItems" @select="(k) => toast.info(`选择了 ${k}`)">
            <template #trigger><GxButton>菜单</GxButton></template>
          </GxDropdown>
          <GxButton @click="modal = 'md'">打开对话框</GxButton>
        </div>
        <p v-for="n in 20" :key="n" class="mt-3 text-body text-fg-muted">滚动内容 {{ n }}</p>
      </div>
      <template #footer>
        <GxButton @click="drawer = null">取消</GxButton>
        <GxButton variant="primary" @click="drawer = null">保存</GxButton>
      </template>
    </GxDrawer>
  </div>
</template>

<script setup lang="ts">
import { computed, h, reactive, ref } from 'vue'
import { palette } from '@/theme/tokens'
import { GxIcon } from '@/components/icons'
import type { GxIconName } from '@/components/icons'
import {
  GxButton,
  GxConfirmDialog,
  GxDataTable,
  GxDateRangePicker,
  GxDrawer,
  GxDropdown,
  GxDropdownItem,
  GxEmptyState,
  GxInput,
  GxModal,
  GxPagination,
  GxSearchInput,
  GxSelect,
  GxSkeleton,
  GxSpinner,
  GxStatCard,
  GxStatusBadge,
  GxTag,
  GxTextArea,
  GxToggle,
  GxTooltip,
  useToast
} from '@/components/base'
import type { Column, DropdownItem } from '@/components/base'
import { RowActions, type RowMenuItem } from '@/components/house'

const toast = useToast()

const swatchGroups = [
  { name: 'brand', steps: Object.entries(palette.primary).filter(([k]) => k !== 'DEFAULT') },
  { name: 'success', steps: Object.entries(palette.success).filter(([k]) => k !== 'DEFAULT') },
  { name: 'warning', steps: Object.entries(palette.warning).filter(([k]) => k !== 'DEFAULT') },
  { name: 'danger', steps: Object.entries(palette.danger).filter(([k]) => k !== 'DEFAULT') },
  { name: 'ink', steps: Object.entries(palette.neutral) }
] as { name: string; steps: [string, string][] }[]

const semanticVars = ['--bg', '--bg-hover', '--surface', '--surface-2', '--border', '--border-primary', '--text', '--text-muted', '--icon', '--brand']

const iconNames: GxIconName[] = [
  'search', 'plus', 'edit', 'trash', 'moreHorizontal', 'chevronDown', 'chevronRight', 'chevronLeft', 'close', 'check',
  'refresh', 'copy', 'key', 'users', 'team', 'dashboard', 'settings', 'logout', 'warning', 'info', 'externalLink',
  'filter', 'calendar', 'eye', 'eyeOff'
]

const statIcon = h(GxIcon, { name: 'chartBar', size: '20px' })

const form = reactive({
  name: '',
  bad: '',
  note: '',
  keyword: '',
  role: 'member' as string | number | boolean | null,
  on: true,
  start: '',
  end: ''
})

const roleOptions = [
  { value: 'owner', label: '所有者' },
  { value: 'admin', label: '管理员' },
  { value: 'member', label: '成员' }
]

const menuItems: DropdownItem[] = [
  { key: 'edit', label: '编辑' },
  { key: 'copy', label: '复制' },
  { key: 'div', divider: true },
  { key: 'delete', label: '删除', danger: true }
]
const rowItems: RowMenuItem[] = [
  { key: 'copy', label: '复制', icon: 'copy' },
  { key: 'div', label: '', divider: true },
  { key: 'delete', label: '删除', icon: 'trash', danger: true }
]

const columns: Column[] = [
  { key: 'name', label: '名称', sortable: true, class: 'min-w-[140px]' },
  { key: 'email', label: '邮箱', sortable: true, class: 'min-w-[220px]' },
  { key: 'team', label: '团队', class: 'min-w-[160px]' },
  { key: 'role', label: '角色', class: 'min-w-[120px]' },
  { key: 'status', label: '状态', class: 'min-w-[120px]' },
  { key: 'usage', label: '本月用量', sortable: true, class: 'min-w-[120px]' },
  { key: 'actions', label: '操作' }
]

const allRows = Array.from({ length: 30 }, (_, i) => ({
  id: i + 1,
  name: `成员 ${String(i + 1).padStart(2, '0')}`,
  email: `member${i + 1}@example.com`,
  team: i % 3 === 0 ? '平台组' : '应用组',
  role: i % 7 === 0 ? '管理员' : '成员',
  status: i % 5 === 0 ? '停用' : '启用',
  usage: (i * 137) % 997
}))

const page = ref(1)
const pageSize = ref(20)
const selected = ref<Array<string | number>>([])
const pagedRows = computed(() => allRows.slice((page.value - 1) * pageSize.value, page.value * pageSize.value))

const modal = ref<'sm' | 'md' | 'lg' | 'xl' | null>(null)
const drawer = ref<'sm' | 'md' | 'lg' | 'xl' | null>(null)
const confirmOpen = ref(false)

function onConfirm() {
  confirmOpen.value = false
  toast.success('已删除')
}
</script>
