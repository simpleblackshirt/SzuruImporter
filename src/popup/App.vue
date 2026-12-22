<script lang="ts" setup>
import { onMounted } from "vue";
import { BrowserCommand, SetPostUploadInfoData, SetExactPostId } from "~/models";
import { Runtime } from "webextension-polyfill";
import { isPanelSurface } from "~/env";
import { cfg, useMergeStore, usePopupStore } from "~/stores";
import { refreshTagCategoryColorMap } from "~/dynamicStyle";
import { registerPopupReferrerListener } from "~/webRequest/popupReferrer";
import { usePopupStatePersistence } from "~/popup/composables/usePopupStatePersistence";
import { usePanelPresence } from "~/popup/composables/usePanelPresence";

const pop = usePopupStore();
const merge = useMergeStore();

// Blur-survival: mirror the store into storage.session and adopt the other
// surface's (popup <-> side panel) writes. Runs for the whole page lifetime,
// across route changes; the writer is armed by PopupMain once the opening
// chain (stash pickup -> restore -> grab) has decided the initial state.
usePopupStatePersistence();

// The background's panel-open signal (contextMenu.ts skips opening the popup
// when the panel is open in the grabbed tab's window): a window-scoped
// runtime port, kept alive and reconnected for the page's lifetime. Gates
// itself on isPanelSurface - the popup surface stays silent.
usePanelPresence();

let el: any;
watch(
  cfg,
  (value) => {
    el = refreshTagCategoryColorMap(value.tagCategories, el);
  },
  { immediate: true },
);

onMounted(() => {
  browser.runtime.onMessage.addListener((cmd: BrowserCommand, _sender: Runtime.MessageSender) => {
    console.log("Popup received message:");
    console.dir(cmd);

    switch (cmd.name) {
      case "set_post_upload_info":
        {
          const { postId, instanceId, info } = <SetPostUploadInfoData>cmd.data;
          let post = pop.posts.find((x) => x.id == postId);
          if (post) {
            let instanceSpecificData = post.instanceSpecificData[instanceId];
            if (instanceSpecificData) {
              instanceSpecificData.uploadState = info;
            }
          }
        }
        break;
      case "set_exact_post_id":
        {
          const { postId, instanceId, exactPostId } = <SetExactPostId>cmd.data;
          let post = pop.posts.find((x) => x.id == postId);
          if (post && pop.selectedPostId) {
            let instanceSpecificData = post.instanceSpecificData[instanceId];
            if (instanceSpecificData) {
              if (instanceSpecificData?.reverseSearchResult) {
                instanceSpecificData.reverseSearchResult.exactPostId = exactPostId;
              } else {
                instanceSpecificData.reverseSearchResult = { exactPostId, similarPosts: [] };
              }
            }
          }
        }
        break;
      case "set_post_update_info":
        {
          const data = <SetPostUploadInfoData>cmd.data;
          let existing = merge.uploadInfo.find((x) => x.instanceId == data.instanceId && x.postId == data.postId);
          if (existing) {
            existing.info = data.info;
          } else {
            merge.uploadInfo.push(data);
          }
        }
        break;
    }
  });

  registerPopupReferrerListener((url) => pop.getPostForContentUrl(url));
});
</script>

<template>
  <div class="popup-container" :class="{ panel: isPanelSurface }">
    <router-view />
  </div>
</template>

<style lang="scss">
@use "~/styles/main.scss";
@use "~/styles/popup.scss";
</style>
