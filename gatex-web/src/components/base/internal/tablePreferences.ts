// 表格分页偏好：GateX 固定默认 20 条/页，可选 10 / 20 / 50
const MIN_TABLE_PAGE_SIZE = 5

export const DEFAULT_TABLE_PAGE_SIZE = 20
export const DEFAULT_TABLE_PAGE_SIZE_OPTIONS = [10, 20, 50]

const parsePageSizeForSelection = (value: unknown): number | null => {
  const size = Number(value)
  if (!Number.isInteger(size)) return null
  if (size < MIN_TABLE_PAGE_SIZE) return null
  return size
}

const normalizePageSizeToOptions = (value: number, options: number[]): number => {
  for (const option of options) {
    if (option >= value) {
      return option
    }
  }
  return options[options.length - 1]
}

export const getConfiguredTableDefaultPageSize = (): number => DEFAULT_TABLE_PAGE_SIZE

export const getConfiguredTablePageSizeOptions = (): number[] => [...DEFAULT_TABLE_PAGE_SIZE_OPTIONS]

export const normalizeTablePageSize = (
  value: unknown,
  options: number[] = getConfiguredTablePageSizeOptions()
): number => {
  const sorted = [...options].sort((a, b) => a - b)
  const normalized = parsePageSizeForSelection(value)
  if (normalized !== null) {
    return normalizePageSizeToOptions(normalized, sorted)
  }
  return normalizePageSizeToOptions(getConfiguredTableDefaultPageSize(), sorted)
}
