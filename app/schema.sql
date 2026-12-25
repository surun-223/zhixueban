CREATE DATABASE IF NOT EXISTS `zhixueban`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `zhixueban`;

CREATE TABLE IF NOT EXISTS `users` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `account` VARCHAR(32) NOT NULL,
  `password_hash` VARCHAR(255) NOT NULL,
  `role` ENUM('student', 'admin') NOT NULL DEFAULT 'student',
  `display_name` VARCHAR(64) NOT NULL,
  `grade` VARCHAR(32) NULL,
  `class_name` VARCHAR(64) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `last_login_at` TIMESTAMP NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_users_account` (`account`),
  KEY `idx_users_role` (`role`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `qa_records` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT UNSIGNED NOT NULL,
  `session_id` VARCHAR(128) NOT NULL,
  `stage` VARCHAR(32) NOT NULL,
  `subject` VARCHAR(32) NOT NULL,
  `mode` VARCHAR(64) NOT NULL,
  `question_text` TEXT NOT NULL,
  `answer_text` LONGTEXT NULL,
  `source_snapshot` JSON NULL,
  `answer_status` ENUM('pending', 'completed', 'failed') NOT NULL DEFAULT 'pending',
  `image_attached` TINYINT(1) NOT NULL DEFAULT 0,
  `knowledge_point` VARCHAR(128) NULL,
  `feedback` ENUM('useful', 'useless') NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `answered_at` TIMESTAMP NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_qa_records_user` (`user_id`),
  KEY `idx_qa_records_subject` (`subject`),
  KEY `idx_qa_records_knowledge_point` (`knowledge_point`),
  KEY `idx_qa_records_feedback` (`feedback`),
  KEY `idx_qa_records_created_at` (`created_at`),
  CONSTRAINT `fk_qa_records_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `wrong_questions` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT UNSIGNED NOT NULL,
  `qa_record_id` BIGINT UNSIGNED NULL,
  `title` VARCHAR(120) NOT NULL,
  `stage` VARCHAR(32) NOT NULL,
  `subject` VARCHAR(32) NOT NULL,
  `knowledge_point` VARCHAR(128) NOT NULL DEFAULT '',
  `question_text` TEXT NOT NULL,
  `reference_answer` LONGTEXT NULL,
  `reason` TEXT NOT NULL,
  `image_attached` TINYINT(1) NOT NULL DEFAULT 0,
  `next_review_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `last_reviewed_at` TIMESTAMP NULL DEFAULT NULL,
  `review_count` INT UNSIGNED NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_wrong_questions_user_record` (`user_id`, `qa_record_id`),
  KEY `idx_wrong_questions_user_due` (`user_id`, `next_review_at`),
  CONSTRAINT `fk_wrong_questions_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `practice_attempts` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `wrong_question_id` BIGINT UNSIGNED NOT NULL,
  `review_version` INT UNSIGNED NOT NULL,
  `question_snapshot` JSON NOT NULL,
  `submitted_answer` VARCHAR(40) NULL,
  `is_correct` TINYINT(1) NULL,
  `answered_at` TIMESTAMP NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_practice_review` (`wrong_question_id`, `review_version`),
  CONSTRAINT `fk_practice_wrong_question` FOREIGN KEY (`wrong_question_id`) REFERENCES `wrong_questions` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `answer_evaluation_runs` (
  `id` CHAR(36) NOT NULL,
  `owner_id` BIGINT UNSIGNED NOT NULL,
  `dataset_name` VARCHAR(100) NOT NULL,
  `report` JSON NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_answer_evaluation_owner` (`owner_id`, `created_at`),
  CONSTRAINT `fk_answer_evaluation_owner` FOREIGN KEY (`owner_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `answer_evaluation_reviews` (
  `run_id` CHAR(36) NOT NULL,
  `case_index` INT UNSIGNED NOT NULL,
  `reference_id` VARCHAR(8) NOT NULL,
  `verdict` ENUM('supported', 'unsupported') NOT NULL,
  `note` VARCHAR(500) NOT NULL DEFAULT '',
  PRIMARY KEY (`run_id`, `case_index`, `reference_id`),
  CONSTRAINT `fk_answer_evaluation_review_run` FOREIGN KEY (`run_id`) REFERENCES `answer_evaluation_runs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `knowledge_documents` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `uploader_id` BIGINT UNSIGNED NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `file_type` ENUM('PDF', 'TXT') NOT NULL,
  `stage` VARCHAR(32) NOT NULL,
  `subject` VARCHAR(32) NOT NULL,
  `size_bytes` BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `extracted_text` LONGTEXT NOT NULL,
  `chunk_count` INT UNSIGNED NOT NULL DEFAULT 0,
  `status` ENUM('pending_vector', 'vectorizing', 'vectorized', 'failed') NOT NULL DEFAULT 'pending_vector',
  `vector_job_id` VARCHAR(36) NULL,
  `vector_generation` VARCHAR(36) NULL,
  `vector_completed` INT UNSIGNED NOT NULL DEFAULT 0,
  `vector_attempts` INT UNSIGNED NOT NULL DEFAULT 0,
  `vector_model` VARCHAR(128) NULL,
  `vector_dimensions` INT UNSIGNED NULL,
  `error_message` VARCHAR(500) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_knowledge_documents_uploader` (`uploader_id`),
  KEY `idx_knowledge_documents_stage_subject` (`stage`, `subject`),
  KEY `idx_knowledge_documents_status` (`status`),
  CONSTRAINT `fk_knowledge_documents_uploader` FOREIGN KEY (`uploader_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `knowledge_chunks` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `document_id` BIGINT UNSIGNED NOT NULL,
  `chunk_index` INT UNSIGNED NOT NULL,
  `page_number` INT UNSIGNED NULL,
  `title` VARCHAR(255) NOT NULL,
  `content` TEXT NOT NULL,
  `char_count` INT UNSIGNED NOT NULL DEFAULT 0,
  `token_count` INT UNSIGNED NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_knowledge_chunks_document_index` (`document_id`, `chunk_index`),
  KEY `idx_knowledge_chunks_document` (`document_id`),
  CONSTRAINT `fk_knowledge_chunks_document` FOREIGN KEY (`document_id`) REFERENCES `knowledge_documents` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `knowledge_vectors` (
  `chunk_id` BIGINT UNSIGNED NOT NULL,
  `document_id` BIGINT UNSIGNED NOT NULL,
  `generation` VARCHAR(36) NOT NULL,
  `model` VARCHAR(128) NOT NULL,
  `dimensions` INT UNSIGNED NOT NULL,
  `embedding` JSON NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`chunk_id`, `generation`),
  KEY `idx_vectors_document_generation` (`document_id`, `generation`),
  CONSTRAINT `fk_vectors_chunk` FOREIGN KEY (`chunk_id`) REFERENCES `knowledge_chunks` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_vectors_document` FOREIGN KEY (`document_id`) REFERENCES `knowledge_documents` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
