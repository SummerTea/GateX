/** API keys (mirrors frontend/src/api/keys.ts). The upstream JWT scopes every call to the current member. */
import { http } from './http'
import type { ApiKey, CreateApiKeyRequest, ListKeysParams, PaginatedResponse, UpdateApiKeyRequest } from './types'

export async function listKeys(params: ListKeysParams, signal?: AbortSignal): Promise<PaginatedResponse<ApiKey>> {
  const { data } = await http.get<PaginatedResponse<ApiKey>>('/keys', { params, signal })
  return data
}

export async function createKey(payload: CreateApiKeyRequest): Promise<ApiKey> {
  const { data } = await http.post<ApiKey>('/keys', payload)
  return data
}

export async function updateKey(id: number, updates: UpdateApiKeyRequest): Promise<ApiKey> {
  const { data } = await http.put<ApiKey>(`/keys/${id}`, updates)
  return data
}

export async function deleteKey(id: number): Promise<{ message: string }> {
  const { data } = await http.delete<{ message: string }>(`/keys/${id}`)
  return data
}

export const toggleKeyStatus = (id: number, status: 'active' | 'inactive'): Promise<ApiKey> => updateKey(id, { status })
