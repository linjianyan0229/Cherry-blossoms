<script setup>
import {
  Connection,
  Document,
  Odometer,
  Setting,
  Tools,
  Refresh,
  SwitchButton,
  User,
} from "@element-plus/icons-vue";

defineProps({
  activeView: { type: String, default: "overview" },
  connected: Boolean,
  gatewayStatus: { type: Object, required: true },
  selfId: { type: [String, Number], default: "" },
});
const emit = defineEmits(["navigate", "logout"]);
const navigation = [
  { key: "overview", label: "工作台", icon: Odometer },
  { key: "logs", label: "运行日志", icon: Document },
  { key: "settings", label: "机器人设置", icon: Tools },
  { key: "setup", label: "接入配置", icon: Setting },
  { key: "updates", label: "系统更新", icon: Refresh },
];
</script>

<template>
  <div class="sidebar-content">
    <a
      class="brand"
      href="#overview"
      @click.prevent="emit('navigate', 'overview')"
      aria-label="樱花猫 首页"
    >
      <span class="brand-symbol" aria-hidden="true">
        <svg viewBox="0 0 32 32">
          <rect
            x="5"
            y="6"
            width="9"
            height="20"
            rx="4.5"
            fill="currentColor"
          />
          <rect
            x="18"
            y="6"
            width="9"
            height="10"
            rx="4.5"
            fill="currentColor"
          />
          <rect
            x="18"
            y="20"
            width="9"
            height="6"
            rx="3"
            fill="currentColor"
            opacity=".55"
          />
        </svg>
      </span>
      <span class="brand-copy"
        >樱花<span>猫</span><small>让连接井然有序</small></span
      >
    </a>
    <p class="sidebar-label">工作空间</p>
    <el-menu
      :default-active="activeView"
      class="workspace-menu"
      @select="emit('navigate', $event)"
    >
      <el-menu-item
        v-for="item in navigation"
        :key="item.key"
        :index="item.key"
      >
        <el-icon><component :is="item.icon" /></el-icon>
        <span>{{ item.label }}</span>
      </el-menu-item>
    </el-menu>
    <div class="sidebar-bottom">
      <div class="gateway-mini" :class="{ online: gatewayStatus.online, offline: gatewayStatus.offline }">
        <el-icon class="gateway-mini-icon"><Connection /></el-icon>
        <div>
          <strong>{{ gatewayStatus.label }}</strong
          ><small>{{
            connected && selfId ? `QQ ${selfId}` : "OneBot 11"
          }}</small>
        </div>
        <i class="status-pip" :class="{ online: gatewayStatus.online, offline: gatewayStatus.offline }" />
      </div>
      <div class="account-row">
        <el-avatar :size="34" :icon="User" class="admin-avatar" />
        <div class="account-copy">
          <strong>管理员</strong><small>当前工作空间</small>
        </div>
        <el-tooltip content="退出登录" placement="top">
          <el-button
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
