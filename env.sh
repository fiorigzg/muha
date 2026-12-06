# source before running: GeNN compiles CUDA with g++-13 (system gcc 15 is too new for CUDA 12.4)
export CUDA_PATH=/usr
export NVCC_PREPEND_FLAGS='-ccbin /usr/bin/g++-13'
