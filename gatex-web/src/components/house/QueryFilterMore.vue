<template><slot /></template>

<script setup lang="ts">
import { provide } from 'vue'
import { queryFilterMoreKey } from './queryFilterContext'

provide(queryFilterMoreKey, true)
</script>
