CREATE TABLE `bodytrace_ai_runtime_config` (
	`id` varchar(32) NOT NULL,
	`ai_enabled` boolean NOT NULL DEFAULT true,
	`vision_base_url` varchar(512),
	`vision_api_key_cipher` text,
	`vision_model` varchar(128),
	`pro_vision_model` varchar(128),
	`vision_enable_thinking` boolean NOT NULL DEFAULT false,
	`text_base_url` varchar(512),
	`text_api_key_cipher` text,
	`text_model` varchar(128),
	`pro_text_model` varchar(128),
	`enable_web_search` boolean NOT NULL DEFAULT true,
	`free_daily_vision_limit` int,
	`free_daily_text_limit` int,
	`pro_daily_vision_limit` int,
	`pro_daily_text_limit` int,
	`per_minute_limit` int,
	`updated_by` varchar(255),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_ai_runtime_config_id` PRIMARY KEY(`id`),
	CONSTRAINT `ai_runtime_config_limits_valid` CHECK(
        (`bodytrace_ai_runtime_config`.`free_daily_vision_limit` IS NULL OR (`bodytrace_ai_runtime_config`.`free_daily_vision_limit` >= 1 AND `bodytrace_ai_runtime_config`.`free_daily_vision_limit` <= 100000))
        AND (`bodytrace_ai_runtime_config`.`free_daily_text_limit` IS NULL OR (`bodytrace_ai_runtime_config`.`free_daily_text_limit` >= 1 AND `bodytrace_ai_runtime_config`.`free_daily_text_limit` <= 100000))
        AND (`bodytrace_ai_runtime_config`.`pro_daily_vision_limit` IS NULL OR (`bodytrace_ai_runtime_config`.`pro_daily_vision_limit` >= 1 AND `bodytrace_ai_runtime_config`.`pro_daily_vision_limit` <= 100000))
        AND (`bodytrace_ai_runtime_config`.`pro_daily_text_limit` IS NULL OR (`bodytrace_ai_runtime_config`.`pro_daily_text_limit` >= 1 AND `bodytrace_ai_runtime_config`.`pro_daily_text_limit` <= 100000))
        AND (`bodytrace_ai_runtime_config`.`per_minute_limit` IS NULL OR (`bodytrace_ai_runtime_config`.`per_minute_limit` >= 1 AND `bodytrace_ai_runtime_config`.`per_minute_limit` <= 10000))
      )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
