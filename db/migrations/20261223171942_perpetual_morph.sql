-- void:allow-destructive
-- 上の許可は DROP INDEX のため。同じ列の一意索引に置き換えるだけで、行は削除しない。
-- 一意索引を作る前に、同じ列でsort_orderが重複している列だけを、表示順（sort_order, id）のまま振り直す。
-- 値はfractional-indexingのキー（e + 62進5桁。e00000〜ezzzzz、約9億件まで）。桁数を固定し、件数によらず順序を保つ。
UPDATE `tasks` SET `sort_order` = `ranked`.`key` FROM (
  SELECT `id`, 'e' || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', `n` / 14776336 % 62 + 1, 1)
    || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', `n` / 238328 % 62 + 1, 1)
    || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', `n` / 3844 % 62 + 1, 1)
    || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', `n` / 62 % 62 + 1, 1)
    || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', `n` % 62 + 1, 1) AS `key`
  FROM (
    SELECT `id`, row_number() OVER (PARTITION BY `roadmap_id`, `status` ORDER BY `sort_order`, `id`) - 1 AS `n`
    FROM `tasks`
    WHERE (`roadmap_id`, `status`) IN (
      SELECT `roadmap_id`, `status` FROM `tasks` GROUP BY `roadmap_id`, `status`, `sort_order` HAVING count(*) > 1
    )
  )
) AS `ranked` WHERE `tasks`.`id` = `ranked`.`id`;--> statement-breakpoint
DROP INDEX `tasks_roadmap_status_order_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_roadmap_status_order_unique` ON `tasks` (`roadmap_id`,`status`,`sort_order`);