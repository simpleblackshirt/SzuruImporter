import type { UpdatePostRequest } from "~/api/models";
import type { SzuruSiteConfig } from "./config";
import type { ScrapedPostDetails, TagDetails } from "./post";
import type { ScrapeResults } from "neo-scraper";

export type PostUploadState = "uploading" | "uploaded" | "error";

export class PostUploadInfo {
  state: PostUploadState = "uploading";
  error?: string;
  instancePostId?: number;
  /** Set only when the tag fixup made at least one real change (applyTagFixup). */
  updateTagsState?: {
    totalChanged: number;
  };
  /**
   * Set when at least one tag on the saved post is new to the instance.
   * Counted via the pre-save existence check over ALL post tags - includes
   * backend-auto-created scraped tags, not just staged ones. Suppressed when
   * the existence check fails (success-only reporting, no guessed numbers).
   */
  createdTagsState?: {
    totalCreated: number;
  };
  /**
   * Non-fatal staged-tag warning (e.g. missing tag-creation permission made a
   * staged tag degrade to the stock default-category behavior). Shown as an
   * info banner; the upload itself continues.
   */
  tagCreationWarning?: string;
}

export type BrowserCommandName =
  | "grab_post"
  | "grab_post_element"
  | "upload_post"
  | "set_post_upload_info"
  | "set_exact_post_id"
  | "update_post"
  | "set_post_update_info"
  | "fetch";

export class BrowserCommand<T = any> {
  name: BrowserCommandName;
  data?: T;

  constructor(name: BrowserCommandName, data?: T) {
    this.name = name;
    this.data = data;
  }
}

/** Payload of the grab_post_element command (Firefox element resolution). */
export class GrabPostElementCommandData {
  constructor(public readonly targetElementId?: number) {}
}

export type GrabElementStatus = "ok" | "no-container" | "no-element" | "unsupported-site";

/**
 * Response of the content script to a grab_post_element command. Crossing the
 * message boundary JSON-serializes it (and the ScrapeResults) down to plain
 * objects - the background stash and the popup pickup rely on that shape.
 *
 * details carries a human-readable failure state for empty grabs (no target
 * resolved / no container found), surfaced in the popup's failure banner so a
 * failed grab reports WHICH stage came up empty without needing consoles.
 */
export class GrabElementResult {
  status: GrabElementStatus;
  scrapeResults?: ScrapeResults;
  details?: string;

  constructor(status: GrabElementStatus, scrapeResults?: ScrapeResults, details?: string) {
    this.status = status;
    this.scrapeResults = scrapeResults;
    this.details = details;
  }
}

export class PostUploadCommandData {
  constructor(
    public readonly post: ScrapedPostDetails,
    public readonly selectedSite: SzuruSiteConfig,
    public readonly sendNotifications: boolean,
  ) {}
}

export class SetPostUploadInfoData {
  constructor(
    public instanceId: string,
    public postId: string,
    public info: PostUploadInfo,
  ) {}
}

export class SetExactPostId {
  constructor(
    public readonly instanceId: string,
    public readonly postId: string,
    public readonly exactPostId: number,
  ) {}
}

export class PostUpdateCommandData {
  constructor(
    public readonly postId: number,
    public readonly updateRequest: UpdatePostRequest,
    public readonly selectedSite: SzuruSiteConfig,
    /**
     * Scraped tags involved in the merge - added and already present - so the
     * background can sync their categories and profile urls after the update
     * (see applyTagFixup). Tags the post already has (e.g. an artist tag
     * known by an alias) get their description updated too.
     */
    public readonly scrapedTags: TagDetails[] = [],
  ) {}
}

export class FetchCommandData {
  constructor(
    public readonly url: string,
    public readonly options: RequestInit | undefined = undefined,
  ) {}
}
