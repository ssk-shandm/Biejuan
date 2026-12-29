<template>
  <div class="tour-section-stack">
    <section class="settings-card" data-tour="tour-entry">
      <div class="card-heading">
        <div>
          <span class="section-label">上手引导</span>
          <h3>新手教程</h3>
          <p class="card-description">
            认识题库选择、学习模式和文档转换。指引会标出对应位置，你可以逐步查看，也可以随时跳过。
            需要时可以回到这里重看。
          </p>
        </div>
      </div>
      <div class="tour-entry-actions">
        <button class="tour-start-btn" type="button" @click="emit('startTour')">开始教程</button>
      </div>
    </section>
    <QuickFeedbackCard />
  </div>
</template>

<script setup lang="ts">
import QuickFeedbackCard from './QuickFeedbackCard.vue'

const emit = defineEmits<{ startTour: [] }>()
</script>

<style scoped>
.tour-section-stack {
  display: grid;
  gap: 18px;
}
</style>
