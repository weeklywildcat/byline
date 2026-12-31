import * as migration_20261106_004007_initial from './20261106_004007_initial';
import * as migration_20261106_184806_media_folders_and_library_preview from './20261106_184806_media_folders_and_library_preview';
import * as migration_20261106_233140_collections from './20261106_233140_collections';
import * as migration_20261107_031900_publication_assets from './20261107_031900_publication_assets';
import * as migration_20261107_060721_remove_break_glass from './20261107_060721_remove_break_glass';
import * as migration_20261107_060841_publication_media_pipeline from './20261107_060841_publication_media_pipeline';
import * as migration_20261107_073047_public_snapshot_v1 from './20261107_073047_public_snapshot_v1';
import * as migration_20261107_171524_presence_sessions from './20261107_171524_presence_sessions';
import * as migration_20261107_203133_public_collection_modified_at from './20261107_203133_public_collection_modified_at';
import * as migration_20261107_212937_newsroom_redirects from './20261107_212937_newsroom_redirects';
import * as migration_20261107_214217_newsroom_version_attribution from './20261107_214217_newsroom_version_attribution';
import * as migration_20261107_215529_newsroom_story_activity from './20261107_215529_newsroom_story_activity';
import * as migration_20261107_221914_newsroom_notes_and_health from './20261107_221914_newsroom_notes_and_health';
import * as migration_20261107_224351_remember_story_public_paths from './20261107_224351_remember_story_public_paths';
import * as migration_20261108_163507_video_facts from './20261108_163507_video_facts';
import * as migration_20261108_165129_notifications from './20261108_165129_notifications';
import * as migration_20261108_173200_public_deploy_hook from './20261108_173200_public_deploy_hook';
import * as migration_20261109_035544_reporting from './20261109_035544_reporting';
import * as migration_20261109_130958_front_page from './20261109_130958_front_page';
import * as migration_20261109_134558_distribution from './20261109_134558_distribution';
import * as migration_20261109_161224_live_story_mode from './20261109_161224_live_story_mode';
import * as migration_20261109_164800_live_desk_reason from './20261109_164800_live_desk_reason';
import * as migration_20261109_182945_newsroom_review from './20261109_182945_newsroom_review';
import * as migration_20261109_213214_cms_url_default from './20261109_213214_cms_url_default';
import * as migration_20261110_193200_transcription_jobs from './20261110_193200_transcription_jobs';
import * as migration_20261110_195045_byline_data from './20261110_195045_byline_data';
import * as migration_20261112_141645_hero_site_navigation from './20261112_141645_hero_site_navigation';
import * as migration_20261112_212319_reporting_jobs_schema_drift from './20261112_212319_reporting_jobs_schema_drift';
import * as migration_20261114_010953_welcome_onboarding_request from './20261114_010953_welcome_onboarding_request';
import * as migration_20261117_161800_donation_waitlist from './20261117_161800_donation_waitlist';
import * as migration_20261117_182713_retire_article_polls from './20261117_182713_retire_article_polls';
import * as migration_20261117_184452_wildcat_polls from './20261117_184452_wildcat_polls';
import * as migration_20261118_023730_poll_device_pairing from './20261118_023730_poll_device_pairing';
import * as migration_20261118_133739_poll_version_media_manifest from './20261118_133739_poll_version_media_manifest';
import * as migration_20261118_135007_google_analytics from './20261118_135007_google_analytics';
import * as migration_20261203_002003_mcp_connections from './20261203_002003_mcp_connections';
import * as migration_20261203_181420_mcp_write_access from './20261203_181420_mcp_write_access';
import * as migration_20261203_183953_mcp_advanced_scopes from './20261203_183953_mcp_advanced_scopes';
import * as migration_20261203_193517_mcp_poll_scopes from './20261203_193517_mcp_poll_scopes';
import * as migration_20261207_202458_newsroom_coordination from './20261207_202458_newsroom_coordination';
import * as migration_20261207_213026_forward_planning from './20261207_213026_forward_planning';
import * as migration_20261207_220135_projects_milestones_decisions from './20261207_220135_projects_milestones_decisions';
import * as migration_20261207_221548_meetings from './20261207_221548_meetings';
import * as migration_20261207_230000_modern_auth from './20261207_230000_modern_auth';
import * as migration_20261208_022329_newsroom_activity from './20261208_022329_newsroom_activity';
import * as migration_20261208_031602_mcp_events from './20261208_031602_mcp_events';
import * as migration_20261208_032314_mcp_event_resources from './20261208_032314_mcp_event_resources';
import * as migration_20261208_034247_historical_activity from './20261208_034247_historical_activity';
import * as migration_20261227_234644_web_push from './20261227_234644_web_push';
import * as migration_20261228_033555_story_flow from './20261228_033555_story_flow';
import * as migration_20261228_041709_collaborative_writing from './20261228_041709_collaborative_writing';
import * as migration_20261228_173059_writing_together_setting from './20261228_173059_writing_together_setting';
import * as migration_20261231_202514_nothingburger from './20261231_202514_nothingburger';

export const migrations = [
  {
    up: migration_20261106_004007_initial.up,
    down: migration_20261106_004007_initial.down,
    name: '20261106_004007_initial',
  },
  {
    up: migration_20261106_184806_media_folders_and_library_preview.up,
    down: migration_20261106_184806_media_folders_and_library_preview.down,
    name: '20261106_184806_media_folders_and_library_preview',
  },
  {
    up: migration_20261106_233140_collections.up,
    down: migration_20261106_233140_collections.down,
    name: '20261106_233140_collections',
  },
  {
    up: migration_20261107_031900_publication_assets.up,
    down: migration_20261107_031900_publication_assets.down,
    name: '20261107_031900_publication_assets',
  },
  {
    up: migration_20261107_060721_remove_break_glass.up,
    down: migration_20261107_060721_remove_break_glass.down,
    name: '20261107_060721_remove_break_glass',
  },
  {
    up: migration_20261107_060841_publication_media_pipeline.up,
    down: migration_20261107_060841_publication_media_pipeline.down,
    name: '20261107_060841_publication_media_pipeline',
  },
  {
    up: migration_20261107_073047_public_snapshot_v1.up,
    down: migration_20261107_073047_public_snapshot_v1.down,
    name: '20261107_073047_public_snapshot_v1',
  },
  {
    up: migration_20261107_171524_presence_sessions.up,
    down: migration_20261107_171524_presence_sessions.down,
    name: '20261107_171524_presence_sessions',
  },
  {
    up: migration_20261107_203133_public_collection_modified_at.up,
    down: migration_20261107_203133_public_collection_modified_at.down,
    name: '20261107_203133_public_collection_modified_at',
  },
  {
    up: migration_20261107_212937_newsroom_redirects.up,
    down: migration_20261107_212937_newsroom_redirects.down,
    name: '20261107_212937_newsroom_redirects',
  },
  {
    up: migration_20261107_214217_newsroom_version_attribution.up,
    down: migration_20261107_214217_newsroom_version_attribution.down,
    name: '20261107_214217_newsroom_version_attribution',
  },
  {
    up: migration_20261107_215529_newsroom_story_activity.up,
    down: migration_20261107_215529_newsroom_story_activity.down,
    name: '20261107_215529_newsroom_story_activity',
  },
  {
    up: migration_20261107_221914_newsroom_notes_and_health.up,
    down: migration_20261107_221914_newsroom_notes_and_health.down,
    name: '20261107_221914_newsroom_notes_and_health',
  },
  {
    up: migration_20261107_224351_remember_story_public_paths.up,
    down: migration_20261107_224351_remember_story_public_paths.down,
    name: '20261107_224351_remember_story_public_paths',
  },
  {
    up: migration_20261108_163507_video_facts.up,
    down: migration_20261108_163507_video_facts.down,
    name: '20261108_163507_video_facts',
  },
  {
    up: migration_20261108_165129_notifications.up,
    down: migration_20261108_165129_notifications.down,
    name: '20261108_165129_notifications',
  },
  {
    up: migration_20261108_173200_public_deploy_hook.up,
    down: migration_20261108_173200_public_deploy_hook.down,
    name: '20261108_173200_public_deploy_hook',
  },
  {
    up: migration_20261109_035544_reporting.up,
    down: migration_20261109_035544_reporting.down,
    name: '20261109_035544_reporting',
  },
  {
    up: migration_20261109_130958_front_page.up,
    down: migration_20261109_130958_front_page.down,
    name: '20261109_130958_front_page',
  },
  {
    up: migration_20261109_134558_distribution.up,
    down: migration_20261109_134558_distribution.down,
    name: '20261109_134558_distribution',
  },
  {
    up: migration_20261109_161224_live_story_mode.up,
    down: migration_20261109_161224_live_story_mode.down,
    name: '20261109_161224_live_story_mode',
  },
  {
    up: migration_20261109_164800_live_desk_reason.up,
    down: migration_20261109_164800_live_desk_reason.down,
    name: '20261109_164800_live_desk_reason',
  },
  {
    up: migration_20261109_182945_newsroom_review.up,
    down: migration_20261109_182945_newsroom_review.down,
    name: '20261109_182945_newsroom_review',
  },
  {
    up: migration_20261109_213214_cms_url_default.up,
    down: migration_20261109_213214_cms_url_default.down,
    name: '20261109_213214_cms_url_default',
  },
  {
    up: migration_20261110_193200_transcription_jobs.up,
    down: migration_20261110_193200_transcription_jobs.down,
    name: '20261110_193200_transcription_jobs',
  },
  {
    up: migration_20261110_195045_byline_data.up,
    down: migration_20261110_195045_byline_data.down,
    name: '20261110_195045_byline_data',
  },
  {
    up: migration_20261112_141645_hero_site_navigation.up,
    down: migration_20261112_141645_hero_site_navigation.down,
    name: '20261112_141645_hero_site_navigation',
  },
  {
    up: migration_20261112_212319_reporting_jobs_schema_drift.up,
    down: migration_20261112_212319_reporting_jobs_schema_drift.down,
    name: '20261112_212319_reporting_jobs_schema_drift',
  },
  {
    up: migration_20261114_010953_welcome_onboarding_request.up,
    down: migration_20261114_010953_welcome_onboarding_request.down,
    name: '20261114_010953_welcome_onboarding_request',
  },
  {
    up: migration_20261117_161800_donation_waitlist.up,
    down: migration_20261117_161800_donation_waitlist.down,
    name: '20261117_161800_donation_waitlist',
  },
  {
    up: migration_20261117_182713_retire_article_polls.up,
    down: migration_20261117_182713_retire_article_polls.down,
    name: '20261117_182713_retire_article_polls',
  },
  {
    up: migration_20261117_184452_wildcat_polls.up,
    down: migration_20261117_184452_wildcat_polls.down,
    name: '20261117_184452_wildcat_polls',
  },
  {
    up: migration_20261118_023730_poll_device_pairing.up,
    down: migration_20261118_023730_poll_device_pairing.down,
    name: '20261118_023730_poll_device_pairing',
  },
  {
    up: migration_20261118_133739_poll_version_media_manifest.up,
    down: migration_20261118_133739_poll_version_media_manifest.down,
    name: '20261118_133739_poll_version_media_manifest',
  },
  {
    up: migration_20261118_135007_google_analytics.up,
    down: migration_20261118_135007_google_analytics.down,
    name: '20261118_135007_google_analytics',
  },
  {
    up: migration_20261203_002003_mcp_connections.up,
    down: migration_20261203_002003_mcp_connections.down,
    name: '20261203_002003_mcp_connections',
  },
  {
    up: migration_20261203_181420_mcp_write_access.up,
    down: migration_20261203_181420_mcp_write_access.down,
    name: '20261203_181420_mcp_write_access',
  },
  {
    up: migration_20261203_183953_mcp_advanced_scopes.up,
    down: migration_20261203_183953_mcp_advanced_scopes.down,
    name: '20261203_183953_mcp_advanced_scopes',
  },
  {
    up: migration_20261203_193517_mcp_poll_scopes.up,
    down: migration_20261203_193517_mcp_poll_scopes.down,
    name: '20261203_193517_mcp_poll_scopes',
  },
  {
    up: migration_20261207_202458_newsroom_coordination.up,
    down: migration_20261207_202458_newsroom_coordination.down,
    name: '20261207_202458_newsroom_coordination',
  },
  {
    up: migration_20261207_213026_forward_planning.up,
    down: migration_20261207_213026_forward_planning.down,
    name: '20261207_213026_forward_planning',
  },
  {
    up: migration_20261207_220135_projects_milestones_decisions.up,
    down: migration_20261207_220135_projects_milestones_decisions.down,
    name: '20261207_220135_projects_milestones_decisions',
  },
  {
    up: migration_20261207_221548_meetings.up,
    down: migration_20261207_221548_meetings.down,
    name: '20261207_221548_meetings',
  },
  {
    up: migration_20261207_230000_modern_auth.up,
    down: migration_20261207_230000_modern_auth.down,
    name: '20261207_230000_modern_auth',
  },
  {
    up: migration_20261208_022329_newsroom_activity.up,
    down: migration_20261208_022329_newsroom_activity.down,
    name: '20261208_022329_newsroom_activity',
  },
  {
    up: migration_20261208_031602_mcp_events.up,
    down: migration_20261208_031602_mcp_events.down,
    name: '20261208_031602_mcp_events',
  },
  {
    up: migration_20261208_032314_mcp_event_resources.up,
    down: migration_20261208_032314_mcp_event_resources.down,
    name: '20261208_032314_mcp_event_resources',
  },
  {
    up: migration_20261208_034247_historical_activity.up,
    down: migration_20261208_034247_historical_activity.down,
    name: '20261208_034247_historical_activity',
  },
  {
    up: migration_20261227_234644_web_push.up,
    down: migration_20261227_234644_web_push.down,
    name: '20261227_234644_web_push',
  },
  {
    up: migration_20261228_033555_story_flow.up,
    down: migration_20261228_033555_story_flow.down,
    name: '20261228_033555_story_flow',
  },
  {
    up: migration_20261228_041709_collaborative_writing.up,
    down: migration_20261228_041709_collaborative_writing.down,
    name: '20261228_041709_collaborative_writing',
  },
  {
    up: migration_20261228_173059_writing_together_setting.up,
    down: migration_20261228_173059_writing_together_setting.down,
    name: '20261228_173059_writing_together_setting',
  },
  {
    up: migration_20261231_202514_nothingburger.up,
    down: migration_20261231_202514_nothingburger.down,
    name: '20261231_202514_nothingburger'
  },
];
