ALTER TABLE `bodytrace_workout_log` DROP CONSTRAINT `workout_log_values_valid`;--> statement-breakpoint
ALTER TABLE `bodytrace_workout_log` ADD CONSTRAINT `workout_log_values_valid` CHECK (
        `bodytrace_workout_log`.`set_count` >= 1 AND `bodytrace_workout_log`.`set_count` <= 30
        AND `bodytrace_workout_log`.`total_reps` >= 1
        AND `bodytrace_workout_log`.`max_weight_kg` >= 0 AND `bodytrace_workout_log`.`max_weight_kg` <= 1000
        AND `bodytrace_workout_log`.`total_volume_kg` >= 0
        AND `bodytrace_workout_log`.`version` > 0
        AND JSON_TYPE(`bodytrace_workout_log`.`sets`) = 'ARRAY'
        AND JSON_LENGTH(`bodytrace_workout_log`.`sets`) >= 1
        AND JSON_LENGTH(`bodytrace_workout_log`.`sets`) <= 30
      );