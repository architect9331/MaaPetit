@echo off
cd /d "%~dp0.."
set "PYTHONPATH=src"
python -m maapetit.agent.action.visit_matrix
if errorlevel 1 pause
