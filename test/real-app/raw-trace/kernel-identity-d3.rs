// Build this adapter inside a disposable, fixed App source archive.
use agilelynx_lib::{db, kernel_dist::KernelDist};
use anyhow::{ensure, Result};
use std::path::Path;

#[tokio::main]
async fn main() -> Result<()> {
    let arguments: Vec<_> = std::env::args_os().skip(1).collect();
    let [executable, scratch] = arguments.as_slice() else {
        anyhow::bail!("Use trace-d3-kernel-identity <absolute executable> <new scratch directory>");
    };
    let executable = Path::new(executable);
    let scratch = Path::new(scratch);
    ensure!(
        executable.is_absolute() && scratch.is_absolute(),
        "Absolute paths are required"
    );
    std::fs::create_dir(scratch)?;
    let kernels = KernelDist::new(db::open(&scratch.join("registry.sqlite"))?);
    let registered = kernels.register_dev(executable).await?;
    let identity = kernels
        .identify_exact(registered.major, registered.build)
        .await?;
    println!("{}", serde_json::to_string(&identity)?);
    Ok(())
}
