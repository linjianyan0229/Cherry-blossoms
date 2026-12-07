<script setup>
import {
  Connection,
  Document,
  Odometer,
  Refresh,
  SwitchButton,
  Tools,
  User,
} from "@element-plus/icons-vue";

defineProps({
  activeView: { type: String, default: "overview" },
  connected: Boolean,
  gatewayStatus: { type: Object, required: true },
  selfId: { type: [String, Number], default: "" },
  mode: { type: String, default: "dock" },
});
const emit = defineEmits(["navigate", "logout"]);
const navigation = [
  { key: "overview", label: "工作台", icon: Odometer },
  { key: "logs", label: "运行日志", icon: Document },
  { key: "settings", label: "机器人设置", icon: Tools },
  { key: "updates", label: "系统更新", icon: Refresh },
];
</script>

<template>
  <div class="sidebar-content" :class="mode === 'drawer' ? 'is-drawer' : 'is-dock'">
    <a
      class="brand"
      href="#overview"
      aria-label="樱花猫 首页"
      @click.prevent="emit('navigate', 'overview')"
    >
      <span class="brand-symbol" aria-hidden="true">
        <svg viewBox="0 0 32 32">
          <path d="M16 16C6 17 4 9 8 7c4-2 8 3 8 9Z" fill="currentColor" />
          <path d="M16 16C12 7 18 2 21 5c4 3 1 8-5 11Z" fill="currentColor" opacity=".82" />
          <path d="M16 16C23 8 30 13 27 18c-2 4-8 3-11-2Z" fill="currentColor" />
          <path d="M16 16C26 19 24 27 19 27c-5 0-6-6-3-11Z" fill="currentColor" opacity=".82" />
          <path d="M16 16C17 26 9 29 6 24c-2-4 3-8 10-8Z" fill="currentColor" />
        </svg>
      </span>
      <span class="brand-copy">
        <strong>樱花<span>猫</span></strong>
        <small>ONEBOT ATELIER</small>
      </span>
    </a>

    <el-menu
      :default-active="activeView"
      :mode="mode === 'drawer' ? 'vertical' : 'horizontal'"
      :ellipsis="false"
      class="workspace-menu"
      @select="emit('navigate', $event)"
    >
      <el-menu-item
        v-for="item in navigation"
        :key="item.key"
        :index="item.key"
        :aria-current="activeView === item.key ? 'page' : undefined"
      >
        <el-icon><component :is="item.icon" /></el-icon>
        <span>{{ item.label }}</span>
      </el-menu-item>
    </el-menu>

    <div class="sidebar-bottom">
      <div
        class="gateway-mini"
        :class="{ online: gatewayStatus.online, offline: gatewayStatus.offline }"
      >
        <i
          class="status-pip"
          :class="{ online: gatewayStatus.online, offline: gatewayStatus.offline }"
        />
        <el-icon class="gateway-mini-icon"><Connection /></el-icon>
        <div class="gateway-mini-copy">
          <strong>{{ gatewayStatus.label }}</strong>
          <small>{{ connected && selfId ? `QQ ${selfId}` : "OneBot 11" }}</small>
        </div>
      </div>

      <slot name="actions" />

      <div class="account-row">
        <el-avatar v-if="mode === 'drawer'" :size="32" :icon="User" class="admin-avatar" />
        <div v-if="mode === 'drawer'" class="account-copy">
          <strong>管理员</strong>
          <small>当前工作空间</small>
        </div>
        <el-tooltip content="退出登录" placement="bottom">
          <el-button
            class="logout-button"
            text
            circle
            :icon="SwitchButton"
            aria-label="退出登录"
            @click="emit('logout')"
          />
        </el-tooltip>
      </div>
    </div>
  </div>
</template>
