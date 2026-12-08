use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, anyhow, ensure};
use directories::ProjectDirs;
use serde::{Deserialize, Serialize};

use crate::catalog::{ModelArtifact, ModelCatalog};
use crate::engine::capabilities::{ModelFamilyId, RuntimeId};

const INSTALL_METADATA_FILENAME: &str = "install.json";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelStoreInfo {
    pub override_path: Option<PathBuf>,
    pub path: PathBuf,
    pub using_default_path: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstallMetadata {
    pub artifacts: Vec<InstalledArtifact>,
    #[serde(rename = "catalogVersion")]
    pub catalog_version: u32,
    #[serde(rename = "runtimeId")]
    pub runtime_id: RuntimeId,
    #[serde(rename = "familyId")]
    pub family_id: ModelFamilyId,
    #[serde(rename = "installedAtUnixMs")]
    pub installed_at_unix_ms: u64,
    #[serde(rename = "modelId")]
    pub model_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstalledArtifact {
    #[serde(default, rename = "artifactId")]
    pub artifact_id: String,
    pub filename: String,
    pub sha256: String,
    #[serde(rename = "sizeBytes")]
    pub size_bytes: u64,
    #[serde(default, rename = "voiceId", skip_serializing_if = "Option::is_none")]
    pub voice_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstalledModelRecord {
    #[serde(rename = "catalogVersion")]
    pub catalog_version: u32,
    #[serde(rename = "runtimeId")]
    pub runtime_id: RuntimeId,
    #[serde(rename = "familyId")]
    pub family_id: ModelFamilyId,
    #[serde(rename = "installPath")]
    pub install_path: String,
    #[serde(rename = "installedAtUnixMs")]
    pub installed_at_unix_ms: u64,
    #[serde(rename = "installedArtifactIds")]
    pub installed_artifact_ids: Vec<String>,
    #[serde(rename = "modelId")]
    pub model_id: String,
    #[serde(rename = "runtimePath")]
    pub runtime_path: Option<String>,
    #[serde(rename = "totalSizeBytes")]
    pub total_size_bytes: u64,
    #[serde(rename = "installedVoiceIds")]
    pub installed_voice_ids: Vec<String>,
}

pub fn create_install_metadata(
    catalog: &ModelCatalog,
    runtime_id: RuntimeId,
    family_id: ModelFamilyId,
    model_id: &str,
) -> Result<InstallMetadata> {
    let model = catalog
        .find_model(runtime_id, family_id, model_id)
        .ok_or_else(|| {
            anyhow!(
                "unknown model {}:{}:{model_id}",
                runtime_id.as_str(),
                family_id.as_str()
            )
        })?;

    let artifacts = model
        .artifacts
        .iter()
        .filter(|artifact| artifact.required)
        .cloned()
        .collect::<Vec<_>>();
    create_install_metadata_for_artifacts(catalog, runtime_id, family_id, model_id, &artifacts)
}

pub fn create_install_metadata_for_artifacts(
    catalog: &ModelCatalog,
    runtime_id: RuntimeId,
    family_id: ModelFamilyId,
    model_id: &str,
    artifacts: &[ModelArtifact],
) -> Result<InstallMetadata> {
    ensure!(
        catalog
            .find_model(runtime_id, family_id, model_id)
            .is_some(),
        "unknown model {}:{}:{model_id}",
        runtime_id.as_str(),
        family_id.as_str()
    );

    Ok(InstallMetadata {
        artifacts: artifacts
            .iter()
            .map(|artifact| InstalledArtifact {
                artifact_id: artifact.artifact_id.clone(),
                filename: artifact.filename.clone(),
                sha256: artifact.restore.as_ref().map_or_else(
                    || artifact.sha256.clone(),
                    |restored| restored.sha256.clone(),
                ),
                size_bytes: artifact
                    .restore
                    .as_ref()
                    .map_or(artifact.size_bytes, |restored| restored.size_bytes),
                voice_id: artifact.voice_id.clone(),
            })
            .collect(),
        catalog_version: catalog.catalog_version,
        runtime_id,
        family_id,
        installed_at_unix_ms: current_unix_ms()?,
        model_id: model_id.to_string(),
    })
}

pub fn read_install_metadata(install_dir: &Path) -> Result<InstallMetadata> {
    let metadata_path = install_dir.join(INSTALL_METADATA_FILENAME);
    let json = std::fs::read_to_string(&metadata_path)
        .with_context(|| format!("failed to read {}", metadata_path.display()))?;
    serde_json::from_str(&json)
        .with_context(|| format!("failed to parse {}", metadata_path.display()))
}

/// Rejects model ids that are not safe to use as a single path component:
/// empty, `.`/`..`, containing a path separator, or otherwise absolute.
///
/// `model_id` arrives over the wire with no other validation (see
/// `Command::RemoveModel`/`Command::InstallModel`), so every path built from
/// it must be checked here rather than relying on callers to do it.
fn validate_path_component(model_id: &str) -> Result<()> {
    let mut components = Path::new(model_id).components();
    let is_single_normal_component = !model_id.contains('/')
        && !model_id.contains('\\')
        && !model_id.contains(':')
        && matches!(components.next(), Some(Component::Normal(_)))
        && components.next().is_none();

    ensure!(is_single_normal_component, "invalid model id: {model_id:?}");
    Ok(())
}

pub fn resolve_catalog_model_runtime_path(
    catalog: &ModelCatalog,
    model_store_root: &Path,
    runtime_id: RuntimeId,
    family_id: ModelFamilyId,
    model_id: &str,
) -> Result<PathBuf> {
    let install_dir = resolve_model_install_dir(model_store_root, runtime_id, family_id, model_id)?;
    let metadata = read_install_metadata(&install_dir)?;
    ensure!(
        metadata.runtime_id == runtime_id
            && metadata.family_id == family_id
            && metadata.model_id == model_id,
        "install metadata does not match {}:{}:{model_id}",
        runtime_id.as_str(),
        family_id.as_str()
    );

    for artifact in &metadata.artifacts {
        let artifact_path = install_dir.join(&artifact.filename);
        ensure!(
            artifact_path.is_file(),
            "required installed artifact is missing: {}",
            artifact_path.display()
        );
    }

    let model = catalog
        .find_model(runtime_id, family_id, model_id)
        .ok_or_else(|| {
            anyhow!(
                "unknown model {}:{}:{model_id}",
                runtime_id.as_str(),
                family_id.as_str()
            )
        })?;
    let primary_artifact = model.primary_artifact().ok_or_else(|| {
        anyhow!(
            "model {}:{}:{model_id} is missing a transcription artifact",
            runtime_id.as_str(),
            family_id.as_str()
        )
    })?;
    let runtime_path = install_dir.join(&primary_artifact.filename);

    ensure!(
        runtime_path.is_file(),
        "runtime model file is missing: {}",
        runtime_path.display()
    );

    Ok(runtime_path)
}

pub fn resolve_model_install_dir(
    model_store_root: &Path,
    runtime_id: RuntimeId,
    family_id: ModelFamilyId,
    model_id: &str,
) -> Result<PathBuf> {
    validate_path_component(model_id)?;

    Ok(model_store_root
        .join(runtime_id.as_str())
        .join(family_id.as_str())
        .join(model_id))
}

pub fn resolve_model_store_info(model_store_path_override: Option<&str>) -> Result<ModelStoreInfo> {
    match model_store_path_override
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(override_value) => {
            let override_path = PathBuf::from(override_value);
            ensure!(
                override_path.is_absolute(),
                "Model store override must be an absolute path."
            );

            Ok(ModelStoreInfo {
                override_path: Some(override_path.clone()),
                path: override_path,
                using_default_path: false,
            })
        }
        None => {
            let project_dirs = ProjectDirs::from("", "", "obsidian-local-stt")
                .ok_or_else(|| anyhow!("failed to resolve the default model store directory"))?;
            let path = project_dirs.data_local_dir().join("models");

            Ok(ModelStoreInfo {
                override_path: None,
                path,
                using_default_path: true,
            })
        }
    }
}

/// Check an existing store or the nearest existing parent without modifying it.
/// This detects common invalid paths, but cannot guarantee a later write succeeds.
pub fn validate_model_store_destination(path: &Path) -> Result<()> {
    let mut candidate = path;
    loop {
        match std::fs::metadata(candidate) {
            Ok(metadata) => {
                ensure!(
                    metadata.is_dir(),
                    "Model store destination is not a directory."
                );
                return Ok(());
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if std::fs::symlink_metadata(candidate).is_ok() {
                    anyhow::bail!("Model store path contains a broken symbolic link.");
                }
                candidate = candidate
                    .parent()
                    .ok_or_else(|| anyhow!("Model store parent is unavailable."))?;
            }
            Err(error) => return Err(error).context("Cannot access the model store folder"),
        }
    }
}

pub fn remove_installed_model(
    model_store_root: &Path,
    runtime_id: RuntimeId,
    family_id: ModelFamilyId,
    model_id: &str,
) -> Result<bool> {
    let install_dir = resolve_model_install_dir(model_store_root, runtime_id, family_id, model_id)?;

    if !install_dir.exists() {
        return Ok(false);
    }

    std::fs::remove_dir_all(&install_dir)
        .with_context(|| format!("failed to remove {}", install_dir.display()))?;
    Ok(true)
}

pub fn scan_installed_models(
    catalog: &ModelCatalog,
    model_store_root: &Path,
) -> Result<Vec<InstalledModelRecord>> {
    let mut installed_models = Vec::new();

    if !model_store_root.exists() {
        return Ok(installed_models);
    }

    for runtime_entry in std::fs::read_dir(model_store_root)
        .with_context(|| format!("failed to read {}", model_store_root.display()))?
    {
        let runtime_entry = runtime_entry?;
        let runtime_path = runtime_entry.path();

        if !runtime_path.is_dir() {
            continue;
        }

        for family_entry in std::fs::read_dir(&runtime_path)
            .with_context(|| format!("failed to read {}", runtime_path.display()))?
        {
            let family_entry = family_entry?;
            let family_path = family_entry.path();

            if !family_path.is_dir() {
                continue;
            }

            for model_entry in std::fs::read_dir(&family_path)
                .with_context(|| format!("failed to read {}", family_path.display()))?
            {
                let model_entry = model_entry?;
                let install_dir = model_entry.path();

                if !install_dir.is_dir() {
                    continue;
                }

                let metadata = match read_install_metadata(&install_dir) {
                    Ok(metadata) => metadata,
                    Err(_) => continue,
                };

                let expected_install_dir = match resolve_model_install_dir(
                    model_store_root,
                    metadata.runtime_id,
                    metadata.family_id,
                    &metadata.model_id,
                ) {
                    Ok(path) => path,
                    Err(_) => continue,
                };
                if install_dir != expected_install_dir {
                    continue;
                }

                if metadata
                    .artifacts
                    .iter()
                    .any(|artifact| !install_dir.join(&artifact.filename).is_file())
                {
                    continue;
                }

                let runtime_path = catalog
                    .find_model(metadata.runtime_id, metadata.family_id, &metadata.model_id)
                    .and_then(|model| model.primary_artifact())
                    .map(|artifact| install_dir.join(&artifact.filename))
                    .filter(|path| path.is_file());

                installed_models.push(InstalledModelRecord {
                    catalog_version: metadata.catalog_version,
                    runtime_id: metadata.runtime_id,
                    family_id: metadata.family_id,
                    install_path: install_dir.display().to_string(),
                    installed_at_unix_ms: metadata.installed_at_unix_ms,
                    installed_artifact_ids: metadata
                        .artifacts
                        .iter()
                        .map(|artifact| artifact.artifact_id.clone())
                        .collect(),
                    model_id: metadata.model_id,
                    runtime_path: runtime_path.map(|path| path.display().to_string()),
                    total_size_bytes: metadata
                        .artifacts
                        .iter()
                        .map(|artifact| artifact.size_bytes)
                        .sum(),
                    installed_voice_ids: metadata
                        .artifacts
                        .iter()
                        .filter_map(|artifact| artifact.voice_id.clone())
                        .collect(),
                });
            }
        }
    }

    installed_models.sort_by(|left, right| left.model_id.cmp(&right.model_id));
    Ok(installed_models)
}

pub fn write_install_metadata(install_dir: &Path, metadata: &InstallMetadata) -> Result<()> {
    std::fs::create_dir_all(install_dir)
        .with_context(|| format!("failed to create {}", install_dir.display()))?;
    let metadata_path = install_dir.join(INSTALL_METADATA_FILENAME);
    let json =
        serde_json::to_string_pretty(metadata).context("failed to serialize install metadata")?;
    std::fs::write(&metadata_path, json)
        .with_context(|| format!("failed to write {}", metadata_path.display()))?;
    Ok(())
}

fn current_unix_ms() -> Result<u64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .context("system clock moved backwards")?
        .as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use std::fs::{create_dir_all, write};

    use super::{
        InstallMetadata, InstalledArtifact, read_install_metadata, remove_installed_model,
        resolve_model_install_dir, resolve_model_store_info, scan_installed_models,
        write_install_metadata,
    };
    use crate::catalog::{
        ArtifactRole, CatalogModel, ModelArtifact, ModelCatalog, ModelCollection,
        ModelFamilyDescriptor, ModelRuntimeDescriptor,
    };
    use crate::engine::capabilities::{ModelFamilyId, ModelTask, RuntimeId};

    #[test]
    fn resolve_model_store_info_uses_absolute_override() {
        let override_path = std::env::temp_dir().join("obsidian-local-stt-models");
        let override_str = override_path.to_str().expect("temp path should be UTF-8");

        let info = resolve_model_store_info(Some(override_str)).expect("override should resolve");

        assert_eq!(info.path, override_path);
        assert!(!info.using_default_path);
    }

    #[test]
    fn write_and_read_install_metadata_round_trip() {
        let temp_dir = tempfile_dir("metadata");
        let metadata = InstallMetadata {
            artifacts: vec![InstalledArtifact {
                artifact_id: "model".to_string(),
                filename: "model.bin".to_string(),
                sha256: "abc".to_string(),
                size_bytes: 42,
                voice_id: None,
            }],
            catalog_version: 2,
            runtime_id: RuntimeId::WhisperCpp,
            family_id: ModelFamilyId::Whisper,
            installed_at_unix_ms: 99,
            model_id: "small".to_string(),
        };

        write_install_metadata(&temp_dir, &metadata).expect("metadata should write");
        let loaded = read_install_metadata(&temp_dir).expect("metadata should read");

        assert_eq!(loaded, metadata);
    }

    #[test]
    fn scan_installed_models_ignores_missing_artifacts() {
        let temp_dir = tempfile_dir("scan");
        let install_dir = temp_dir.join("whisper_cpp").join("whisper").join("small");
        create_dir_all(&install_dir).expect("install dir should create");
        write_install_metadata(
            &install_dir,
            &InstallMetadata {
                artifacts: vec![InstalledArtifact {
                    artifact_id: "model".to_string(),
                    filename: "missing.bin".to_string(),
                    sha256: "abc".to_string(),
                    size_bytes: 10,
                    voice_id: None,
                }],
                catalog_version: 2,
                runtime_id: RuntimeId::WhisperCpp,
                family_id: ModelFamilyId::Whisper,
                installed_at_unix_ms: 10,
                model_id: "small".to_string(),
            },
        )
        .expect("metadata should write");

        let installed =
            scan_installed_models(&sample_catalog(), &temp_dir).expect("scan should succeed");

        assert!(installed.is_empty());
    }

    #[test]
    fn scan_installed_models_ignores_stale_backup_directories() {
        let temp_dir = tempfile_dir("scan-backup");
        let install_dir = temp_dir.join("whisper_cpp").join("whisper").join("small");
        let backup_dir = install_dir.with_extension("backup-stale");
        let metadata = InstallMetadata {
            artifacts: vec![InstalledArtifact {
                artifact_id: "model".to_string(),
                filename: "model.bin".to_string(),
                sha256: "abc".to_string(),
                size_bytes: 10,
                voice_id: None,
            }],
            catalog_version: 2,
            runtime_id: RuntimeId::WhisperCpp,
            family_id: ModelFamilyId::Whisper,
            installed_at_unix_ms: 10,
            model_id: "small".to_string(),
        };
        for directory in [&install_dir, &backup_dir] {
            create_dir_all(directory).expect("install dir should create");
            write(directory.join("model.bin"), b"model").expect("artifact should write");
            write_install_metadata(directory, &metadata).expect("metadata should write");
        }

        let installed =
            scan_installed_models(&sample_catalog(), &temp_dir).expect("scan should succeed");

        assert_eq!(installed.len(), 1);
        assert_eq!(installed[0].install_path, install_dir.display().to_string());
    }

    #[test]
    fn resolve_model_install_dir_rejects_unsafe_model_ids() {
        let store_root = tempfile_dir("resolve-unsafe");

        for unsafe_model_id in ["../x", "a/b", "a\\b", "/etc", "..", ".", ""] {
            let result = resolve_model_install_dir(
                &store_root,
                RuntimeId::WhisperCpp,
                ModelFamilyId::Whisper,
                unsafe_model_id,
            );
            assert!(
                result.is_err(),
                "expected {unsafe_model_id:?} to be rejected"
            );
        }
    }

    #[test]
    fn resolve_model_install_dir_accepts_plain_model_id() {
        let store_root = tempfile_dir("resolve-safe");

        let install_dir = resolve_model_install_dir(
            &store_root,
            RuntimeId::WhisperCpp,
            ModelFamilyId::Whisper,
            "small",
        )
        .expect("plain model id should resolve");

        assert_eq!(
            install_dir,
            store_root.join("whisper_cpp").join("whisper").join("small")
        );
    }

    #[test]
    fn remove_installed_model_rejects_path_traversal_and_does_not_delete_outside_store() {
        let workspace = tempfile_dir("remove-traversal-workspace");
        let store_root = workspace.join("store");
        create_dir_all(&store_root).expect("store root should create");

        // A sibling directory outside the model store that a traversal
        // attempt could otherwise reach and delete.
        let outside_dir = workspace.join("Documents");
        create_dir_all(&outside_dir).expect("outside dir should create");
        write(outside_dir.join("keep.txt"), b"do not delete").expect("marker file should write");

        for unsafe_model_id in ["../../Documents", "../x", "a/b", "..", ".", ""] {
            let result = remove_installed_model(
                &store_root,
                RuntimeId::WhisperCpp,
                ModelFamilyId::Whisper,
                unsafe_model_id,
            );
            assert!(
                result.is_err(),
                "expected {unsafe_model_id:?} to be rejected"
            );
        }

        assert!(outside_dir.is_dir(), "outside directory should survive");
        assert!(
            outside_dir.join("keep.txt").is_file(),
            "marker file should survive"
        );
    }

    fn sample_catalog() -> ModelCatalog {
        ModelCatalog {
            catalog_version: 2,
            collections: vec![ModelCollection {
                collection_id: "english".to_string(),
                display_name: "English".to_string(),
                summary: "summary".to_string(),
            }],
            runtimes: vec![ModelRuntimeDescriptor {
                runtime_id: RuntimeId::WhisperCpp,
                display_name: "whisper.cpp".to_string(),
                summary: "summary".to_string(),
            }],
            families: vec![ModelFamilyDescriptor {
                family_id: ModelFamilyId::Whisper,
                runtime_id: RuntimeId::WhisperCpp,
                task: ModelTask::Stt,
                display_name: "Whisper".to_string(),
                summary: "summary".to_string(),
            }],
            models: vec![CatalogModel {
                artifacts: vec![ModelArtifact {
                    artifact_id: "transcription".to_string(),
                    download_url: "https://example.com/model.bin".to_string(),
                    filename: "model.bin".to_string(),
                    required: true,
                    restore: None,
                    role: ArtifactRole::TranscriptionModel,
                    voice_id: None,
                    sha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
                        .to_string(),
                    size_bytes: 10,
                }],
                collection_id: "english".to_string(),
                display_name: "Model".to_string(),
                runtime_id: RuntimeId::WhisperCpp,
                family_id: ModelFamilyId::Whisper,
                task: ModelTask::Stt,
                language_tags: vec!["en".to_string()],
                translation_support: None,
                translation_packs: vec![],
                supports_automatic_language_detection: false,
                default_voice: None,
                license_label: "MIT".to_string(),
                license_url: "https://example.com/license".to_string(),
                model_card_url: None,
                model_id: "small".to_string(),
                notes: vec![],
                source_url: "https://example.com".to_string(),
                summary: "summary".to_string(),
                ux_tags: vec![],
            }],
        }
    }

    fn tempfile_dir(prefix: &str) -> std::path::PathBuf {
        let directory = std::env::temp_dir().join(format!(
            "local-dictation-sidecar-{prefix}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock should move forward")
                .as_nanos()
        ));
        create_dir_all(&directory).expect("temp dir should create");
        write(directory.join("README"), b"").expect("temp dir should be writable");
        std::fs::remove_file(directory.join("README")).expect("temp file should remove");
        directory
    }
}
