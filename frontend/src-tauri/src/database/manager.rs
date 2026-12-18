use sqlx::{migrate::MigrateDatabase, Result, Sqlite, SqlitePool, Transaction};
use std::fs;
use std::path::Path;
use tauri::Manager;

#[derive(Clone)]
pub struct DatabaseManager {
    pool: SqlitePool,
}

impl DatabaseManager {
    pub async fn new(tauri_db_path: &str, backend_db_path: &str) -> Result<Self> {
        if let Some(parent_dir) = Path::new(tauri_db_path).parent() {
            if !parent_dir.exists() {
                fs::create_dir_all(parent_dir).map_err(|e| sqlx::Error::Io(e))?;
            }
        }

        let mut copied_legacy = false;
        if !Path::new(tauri_db_path).exists() {
            if Path::new(backend_db_path).exists() {
                log::info!(
                    "Copying database from {} to {}",
                    backend_db_path,
                    tauri_db_path
                );
                fs::copy(backend_db_path, tauri_db_path).map_err(|e| sqlx::Error::Io(e))?;
                copied_legacy = true;
            } else {
                log::info!("Creating database at {}", tauri_db_path);
                Sqlite::create_database(tauri_db_path).await?;
            }
        }

        let pool = SqlitePool::connect(tauri_db_path).await?;

        match sqlx::migrate!("./migrations").run(&pool).await {
            Ok(()) => Ok(DatabaseManager { pool }),
            Err(e) if copied_legacy => {
                // The old database could not be upgraded to the current layout.
                // Keep the user's original file under a new name and start fresh,
                // instead of failing on every launch.
                pool.close().await;
                log::warn!(
                    "Legacy database {} could not be upgraded ({}). Setting it aside and creating a fresh database.",
                    backend_db_path,
                    e
                );
                Self::set_aside_incompatible_legacy(tauri_db_path, backend_db_path)?;

                Sqlite::create_database(tauri_db_path).await?;
                let pool = SqlitePool::connect(tauri_db_path).await?;
                sqlx::migrate!("./migrations").run(&pool).await?;
                Ok(DatabaseManager { pool })
            }
            Err(e) => Err(e.into()),
        }
    }

    /// Remove the failed copy of a legacy database and rename the original
    /// legacy file so it is no longer picked up on the next launch.
    fn set_aside_incompatible_legacy(tauri_db_path: &str, backend_db_path: &str) -> Result<()> {
        for suffix in ["", "-wal", "-shm"] {
            let path = format!("{}{}", tauri_db_path, suffix);
            if Path::new(&path).exists() {
                fs::remove_file(&path).map_err(|e| sqlx::Error::Io(e))?;
            }
        }

        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let kept_path = format!("{}.incompatible-{}", backend_db_path, stamp);
        fs::rename(backend_db_path, &kept_path).map_err(|e| sqlx::Error::Io(e))?;
        log::warn!("Original legacy database kept at {}", kept_path);
        Ok(())
    }

    // NOTE: So for the first time users they needs to start the application
    // after they can just delete the existing .sqlite file and then copy the existing .db file to
    // the current app dir, So the system detects legacy db and copy it and starts with that data
    // (Newly created .sqlite with the copied content from .db)
    pub async fn new_from_app_handle(app_handle: &tauri::AppHandle) -> Result<Self> {
        // Resolve the app's data directory
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .expect("failed to get app data dir");
        if !app_data_dir.exists() {
            fs::create_dir_all(&app_data_dir).map_err(|e| sqlx::Error::Io(e))?;
        }

        // Define database paths
        let tauri_db_path = app_data_dir
            .join("meeting_minutes.sqlite")
            .to_string_lossy()
            .to_string();
        // Legacy backend DB path (for auto-migration if exists)
        let backend_db_path = app_data_dir
            .join("meeting_minutes.db")
            .to_string_lossy()
            .to_string();

        // WAL file paths for defensive cleanup
        let wal_path = app_data_dir.join("meeting_minutes.sqlite-wal");
        let shm_path = app_data_dir.join("meeting_minutes.sqlite-shm");

        log::info!("Tauri DB path: {}", tauri_db_path);
        log::info!("Legacy backend DB path: {}", backend_db_path);

        // Try to open database with defensive WAL handling
        match Self::new(&tauri_db_path, &backend_db_path).await {
            Ok(db_manager) => {
                log::info!("Database opened successfully");
                Ok(db_manager)
            }
            Err(e) => {
                // Check if error is due to corrupted WAL file
                let error_msg = e.to_string();
                if error_msg.contains("malformed") || error_msg.contains("corrupt") {
                    log::warn!("Database appears corrupted, likely due to orphaned WAL file. Attempting recovery...");
                    log::warn!("Error details: {}", error_msg);

                    // Delete potentially corrupted WAL/SHM files
                    if wal_path.exists() {
                        match fs::remove_file(&wal_path) {
                            Ok(_) => log::info!("Removed orphaned WAL file: {:?}", wal_path),
                            Err(e) => log::warn!("Failed to remove WAL file: {}", e),
                        }
                    }
                    if shm_path.exists() {
                        match fs::remove_file(&shm_path) {
                            Ok(_) => log::info!("Removed orphaned SHM file: {:?}", shm_path),
                            Err(e) => log::warn!("Failed to remove SHM file: {}", e),
                        }
                    }

                    // Retry connection without WAL files
                    log::info!("Retrying database connection after WAL cleanup...");
                    match Self::new(&tauri_db_path, &backend_db_path).await {
                        Ok(db_manager) => {
                            log::info!("Database opened successfully after WAL recovery");
                            Ok(db_manager)
                        }
                        Err(retry_err) => {
                            log::error!("Database connection failed even after WAL cleanup: {}", retry_err);
                            Err(retry_err)
                        }
                    }
                } else {
                    // Not a WAL-related error, propagate original error
                    log::error!("Database connection failed: {}", error_msg);
                    Err(e)
                }
            }
        }
    }

    /// Check if this is the first launch (sqlite database doesn't exist yet)
    pub async fn is_first_launch(app_handle: &tauri::AppHandle) -> Result<bool> {
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .expect("failed to get app data dir");

        let tauri_db_path = app_data_dir.join("meeting_minutes.sqlite");

        Ok(!tauri_db_path.exists())
    }

    /// Import a legacy database from the specified path and initialize
    pub async fn import_legacy_database(
        app_handle: &tauri::AppHandle,
        legacy_db_path: &str,
    ) -> Result<Self> {
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .expect("failed to get app data dir");

        if !app_data_dir.exists() {
            fs::create_dir_all(&app_data_dir).map_err(|e| sqlx::Error::Io(e))?;
        }

        // Copy legacy database to app data directory as meeting_minutes.db
        let target_legacy_path = app_data_dir.join("meeting_minutes.db");
        log::info!(
            "Copying legacy database from {} to {}",
            legacy_db_path,
            target_legacy_path.display()
        );

        fs::copy(legacy_db_path, &target_legacy_path).map_err(|e| sqlx::Error::Io(e))?;

        // Now use the standard initialization which will detect and migrate the legacy db
        Self::new_from_app_handle(app_handle).await
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    pub async fn with_transaction<T, F, Fut>(&self, f: F) -> Result<T>
    where
        F: FnOnce(&mut Transaction<'_, Sqlite>) -> Fut,
        Fut: std::future::Future<Output = Result<T>>,
    {
        let mut tx = self.pool.begin().await?;
        let result = f(&mut tx).await;

        match result {
            Ok(val) => {
                tx.commit().await?;
                Ok(val)
            }
            Err(err) => {
                tx.rollback().await?;
                Err(err)
            }
        }
    }

    /// Cleanup database connection and checkpoint WAL
    /// This should be called on application shutdown to ensure:
    /// - All WAL changes are written to the main database file
    /// - The .wal and .shm files are deleted
    /// - Connection pool is gracefully closed
    pub async fn cleanup(&self) -> Result<()> {
        log::info!("Starting database cleanup...");

        // Force checkpoint of WAL to main database file and remove WAL file
        // TRUNCATE mode: checkpoints all pages AND deletes the WAL file
        match sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .execute(&self.pool)
            .await
        {
            Ok(_) => log::info!("WAL checkpoint completed successfully"),
            Err(e) => log::warn!("WAL checkpoint failed (non-fatal): {}", e),
        }

        // Close the connection pool gracefully
        self.pool.close().await;
        log::info!("Database connection pool closed");

        Ok(())
    }
}

#[cfg(test)]
mod legacy_import_tests {
    use super::DatabaseManager;

    /// An old database whose settings table has a layout the migrations can't
    /// upgrade must be set aside (not deleted) and replaced by a fresh database.
    #[tokio::test]
    async fn incompatible_legacy_database_is_set_aside() {
        let dir = tempfile::tempdir().unwrap();
        let sqlite_path = dir.path().join("meeting_minutes.sqlite");
        let legacy_path = dir.path().join("meeting_minutes.db");

        // Build a synthetic legacy DB with a 17-column settings table.
        {
            let url = format!("sqlite://{}?mode=rwc", legacy_path.display());
            let pool = sqlx::SqlitePool::connect(&url).await.unwrap();
            let cols: Vec<String> = (0..16).map(|i| format!("c{} TEXT", i)).collect();
            sqlx::query(&format!("CREATE TABLE settings (id TEXT PRIMARY KEY, {})", cols.join(", ")))
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query("INSERT INTO settings (id) VALUES ('1')")
                .execute(&pool)
                .await
                .unwrap();
            pool.close().await;
        }

        let manager = DatabaseManager::new(
            sqlite_path.to_str().unwrap(),
            legacy_path.to_str().unwrap(),
        )
        .await
        .expect("a fresh database should be created");

        let (count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM pragma_table_info('settings')")
            .fetch_one(manager.pool())
            .await
            .unwrap();
        assert!(count > 8 && count < 17, "fresh settings table expected, got {} columns", count);

        assert!(!legacy_path.exists(), "legacy file should no longer be picked up");
        let kept: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with("meeting_minutes.db.incompatible-"))
            .collect();
        assert_eq!(kept.len(), 1, "original legacy file should be kept under a new name");
    }
}
