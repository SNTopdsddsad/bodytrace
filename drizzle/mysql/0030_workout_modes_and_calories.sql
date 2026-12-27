ALTER TABLE `bodytrace_workout_log` DROP CONSTRAINT `workout_log_values_valid`;--> statement-breakpoint
ALTER TABLE `bodytrace_workout_exercise` ADD `mode` varchar(16) DEFAULT 'sets' NOT NULL;--> statement-breakpoint
ALTER TABLE `bodytrace_workout_log` ADD `mode` varchar(16) DEFAULT 'sets' NOT NULL;--> statement-breakpoint
ALTER TABLE `bodytrace_workout_log` ADD `duration_minutes` int;--> statement-breakpoint
ALTER TABLE `bodytrace_workout_log` ADD `intensity` varchar(16);--> statement-breakpoint
ALTER TABLE `bodytrace_workout_log` ADD `calories_kcal` int;--> statement-breakpoint
ALTER TABLE `bodytrace_workout_exercise` ADD CONSTRAINT `workout_exercise_mode_valid` CHECK (`bodytrace_workout_exercise`.`mode` IN ('sets', 'duration'));--> statement-breakpoint
ALTER TABLE `bodytrace_workout_log` ADD CONSTRAINT `workout_log_values_valid` CHECK (
        `bodytrace_workout_log`.`version` > 0
        AND (`bodytrace_workout_log`.`calories_kcal` IS NULL OR (`bodytrace_workout_log`.`calories_kcal` >= 1 AND `bodytrace_workout_log`.`calories_kcal` <= 5000))
        AND JSON_TYPE(`bodytrace_workout_log`.`sets`) = 'ARRAY'
        AND (
          (
            `bodytrace_workout_log`.`mode` = 'sets'
            AND `bodytrace_workout_log`.`duration_minutes` IS NULL
            AND `bodytrace_workout_log`.`intensity` IS NULL
            AND `bodytrace_workout_log`.`set_count` >= 1 AND `bodytrace_workout_log`.`set_count` <= 30
            AND `bodytrace_workout_log`.`total_reps` >= 1
            AND `bodytrace_workout_log`.`max_weight_kg` >= 0 AND `bodytrace_workout_log`.`max_weight_kg` <= 1000
            AND `bodytrace_workout_log`.`total_volume_kg` >= 0
            AND JSON_LENGTH(`bodytrace_workout_log`.`sets`) >= 1
            AND JSON_LENGTH(`bodytrace_workout_log`.`sets`) <= 30
          )
          OR
          (
            `bodytrace_workout_log`.`mode` = 'duration'
            AND `bodytrace_workout_log`.`duration_minutes` >= 1 AND `bodytrace_workout_log`.`duration_minutes` <= 600
            AND (`bodytrace_workout_log`.`intensity` IS NULL OR `bodytrace_workout_log`.`intensity` IN ('easy', 'moderate', 'hard'))
            AND `bodytrace_workout_log`.`set_count` = 0
            AND `bodytrace_workout_log`.`total_reps` = 0
            AND `bodytrace_workout_log`.`max_weight_kg` = 0
            AND `bodytrace_workout_log`.`total_volume_kg` = 0
            AND JSON_LENGTH(`bodytrace_workout_log`.`sets`) = 0
          )
        )
      );