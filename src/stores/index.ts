import { defineStore } from "pinia";
import deepMerge from "deepmerge";
import {
  type TagDetails,
  getDefaultTagCategories,
  type GrabIdentity,
  type ScrapedPostDetails,
  type SetPostUploadInfoData,
  type SzuruSiteConfig,
  type TagCategoryColor,
} from "~/models";
import { useStorageLocal } from "~/composables/useStorageLocal";

export const cfg = useStorageLocal(
  "config",
  {
    version: 0,
    addPageUrlToSource: true,
    alwaysUploadAsContent: false,
    sendUploadNotifications: false,
    autoSearchSimilar: false,
    loadTagCounts: true,
    resolveTagAliases: false,
    fetchPostInfo: true,
    useContentTokens: true,
    sites: [] as Array<SzuruSiteConfig>,
    selectedSiteId: undefined as string | undefined,
    addTagImplications: true,
    stagedTagCreation: true,
    addAllParsedTags: true,
    merge: {
      expandOptions: true,
      expandExistingTags: false,
      expandAddTags: true,
      addMissingTags: true,
      appendSource: true,
      mergeSafety: true,
    },
    popup: {
      expandTags: true,
      expandPools: false,
      showSource: true,
      showPools: true,
      showInstancePicker: true,
      keepTagsBetweenPosts: false,
    },
    tagCategories: [] as Array<TagCategoryColor>,
    tagIgnores: [] as Array<TagDetails>,
    deprioritizedTagCategories: ["artist"] as string[],
  },
  {
    mergeDefaults(storageValue, defaults) {
      const cfg = deepMerge(defaults, storageValue);
      const oldVersion = cfg.version;

      // Crappy config migration.
      switch (cfg.version) {
        case 0:
          cfg.version++;

          // Don't clear the existing tagCategories and don't add duplicates.
          for (const cat of getDefaultTagCategories()) {
            if (!cfg.tagCategories.find((x) => x.name == cat.name)) {
              cfg.tagCategories.push(cat);
            }
          }

        // Fall through: the version 1 migration also applies to configs
        // coming straight from version 0.
        case 1:
          cfg.version++;

          // Drop deprioritized categories that no longer exist in
          // tagCategories, so they can't keep deprioritizing tags invisibly.
          cfg.deprioritizedTagCategories = cfg.deprioritizedTagCategories.filter((x) =>
            cfg.tagCategories.some((cat) => cat.name === x),
          );
      }

      if (oldVersion != cfg.version) {
        console.log(`Migrated config from version ${oldVersion} to ${cfg.version}`);
      }

      return cfg;
    },
  },
);

export const usePopupStore = defineStore("popup", {
  state: () => ({
    posts: [] as ScrapedPostDetails[],
    selectedPostId: undefined as string | undefined,
    isSearchingForSimilarPosts: 0,
    /** Failure message of a picked-up context-menu grab, shown as a banner. */
    contextGrabError: undefined as string | undefined,
    /**
     * Where the current posts came from (tab ids + urls + window). Recorded
     * by both grab entry points and persisted with the state: the restore
     * guard only offers persisted info while the active tab is still one of
     * these tabs on the same url (see usePopupStatePersistence).
     */
    grab: undefined as GrabIdentity | undefined,
    /**
     * True while a grab's post-population pipeline is in flight (lofter
     * permalink upgrade, content resolution, info probes): content urls may
     * still change, so uploads and manual similar searches must not start
     * off them. Gated in useUpload/useSimilarSearch; cleared in populatePosts's
     * finally, so a failing pipeline can never wedge it on.
     */
    grabPipelineRunning: false,
  }),
  getters: {
    selectedPost: (state) => {
      return state.posts.find((x) => x.id == state.selectedPostId);
    },
  },
  actions: {
    getPostForContentUrl(contentUrl: string): ScrapedPostDetails | undefined {
      return this.posts.find((x) => x.contentUrl == contentUrl);
    },
  },
});

export const useMergeStore = defineStore("merge", {
  state: () => ({
    uploadInfo: [] as SetPostUploadInfoData[],
    genericError: undefined as string | undefined,
  }),
});
