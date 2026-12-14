# Gas comparison

Deployment: 1,855,534 gas. Local Ganache measurement, solc 0.8.24, optimizer 200 runs.

| Files (N) | N x registerDocument (gas) | 1 x registerBatch (gas) | Saving | Proof size (hashes) | verifyInBatch (gas, free as a call) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 150,273 | 153,277 | 1.0x | 0 | 27,735 |
| 2 | 300,546 | 153,277 | 2.0x | 1 | 28,520 |
| 5 | 751,365 | 153,277 | 4.9x | 1 | 28,520 |
| 10 | 1,502,730 | 153,277 | 9.8x | 2 | 29,281 |
| 20 | 3,005,436 | 153,265 | 19.6x | 3 | 30,031 |
| 50 | 7,513,578 | 153,265 | 49.0x | 3 | 30,032 |
| 100 | 15,027,072 | 153,277 | 98.0x | 4 | 30,805 |
