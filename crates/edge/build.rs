fn main() {
    if std::env::var_os("CARGO_FEATURE_SOAPY").is_some() {
        println!("cargo:rustc-link-lib=SoapySDR");
    }
}
