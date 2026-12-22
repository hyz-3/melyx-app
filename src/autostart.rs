//! Início com o Windows, só para o usuário atual.

use std::ptr::null_mut;

use windows_sys::Win32::System::Registry::{
    HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_BINARY, RRF_RT_REG_SZ, RegDeleteKeyValueW, RegGetValueW,
    RegSetKeyValueW,
};

use crate::{NAME, wide};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
/// Onde o Gerenciador de Tarefas anota o que foi desabilitado por lá.
const APPROVED: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

pub fn is_on() -> bool {
    let (run, approved, name) = (wide(RUN), wide(APPROVED), wide(NAME));
    unsafe {
        let registered = RegGetValueW(
            HKEY_CURRENT_USER,
            run.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_SZ,
            null_mut(),
            null_mut(),
            null_mut(),
        ) == 0;

        // Primeiro byte ímpar = desabilitado no Gerenciador de Tarefas.
        let mut state = [0u8; 64];
        let mut len = state.len() as u32;
        let found = RegGetValueW(
            HKEY_CURRENT_USER,
            approved.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_BINARY,
            null_mut(),
            state.as_mut_ptr().cast(),
            &mut len,
        ) == 0;

        registered && !(found && state[0] & 1 == 1)
    }
}

pub fn set(on: bool) {
    let Ok(exe) = std::env::current_exe() else { return };
    set_for(on, &exe);
}

pub fn set_for(on: bool, exe: &std::path::Path) {
    let (run, approved, name) = (wide(RUN), wide(APPROVED), wide(NAME));
    unsafe {
        // Limpa um "Desabilitado" antigo do Gerenciador de Tarefas.
        RegDeleteKeyValueW(HKEY_CURRENT_USER, approved.as_ptr(), name.as_ptr());
        if !on {
            RegDeleteKeyValueW(HKEY_CURRENT_USER, run.as_ptr(), name.as_ptr());
            return;
        }
        let command = wide(&format!("\"{}\" --tray", exe.display()));
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            run.as_ptr(),
            name.as_ptr(),
            REG_SZ,
            command.as_ptr().cast(),
            (command.len() * 2) as u32,
        );
    }
}
